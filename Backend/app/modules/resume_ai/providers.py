import asyncio
import base64
import json
import re
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime

import httpx

from app.core import Problem
from app.modules.files.storage import pdf_process
from app.modules.resume_ai.extraction import PROMPT, ExtractionError, normalize


class ProviderFailure(Exception):
    def __init__(self, code, *, status=None, retry=True, retry_after=None, provider=None, model=None, defer=False):
        self.code, self.status, self.retry, self.retry_after = code, status, retry, retry_after
        self.provider, self.model = provider, model
        self.defer, self.gemini_503s = defer, 0


def retry_seconds(value):
    try:
        return min(604800, max(0, int(value)))
    except (TypeError, ValueError):
        try:
            return min(604800, max(0, int((parsedate_to_datetime(value) - datetime.now(UTC)).total_seconds())))
        except (ValueError, TypeError, OverflowError):
            return None


def json_object(content):
    if not isinstance(content, str) or not content.strip():
        raise ProviderFailure("EMPTY_PROVIDER_OUTPUT")
    try:
        payload = json.loads(content)
    except ValueError as error:
        raise ProviderFailure("INVALID_PROVIDER_OUTPUT") from error
    if not isinstance(payload, dict):
        raise ProviderFailure("INVALID_PROVIDER_OUTPUT")
    return payload


async def request_json(client, url, payload, headers):
    try:
        async with client.stream("POST", url, json=payload, headers=headers) as response:
            status = response.status_code
            if status != 200:
                retry = status == 429 or status >= 500
                raise ProviderFailure("PROVIDER_RATE_LIMITED" if status == 429 else "PROVIDER_HTTP_ERROR",
                                      status=status, retry=retry,
                                      retry_after=retry_seconds(response.headers.get("retry-after")))
            data = bytearray()
            async for chunk in response.aiter_bytes():
                data.extend(chunk)
                if len(data) > 1_000_000:
                    raise ProviderFailure("INVALID_PROVIDER_OUTPUT")
            return json_object(data.decode("utf-8"))
    except httpx.TimeoutException as error:
        raise ProviderFailure("PROVIDER_TIMEOUT") from error
    except httpx.HTTPError as error:
        raise ProviderFailure("PROVIDER_UNAVAILABLE") from error
    except UnicodeError as error:
        raise ProviderFailure("INVALID_PROVIDER_OUTPUT") from error


def encode(data):
    return base64.b64encode(data).decode("ascii")


class Gemini:
    def __init__(self, config):
        self.model = config.gemini_model.removeprefix("models/")
        self.base = config.gemini_base_url.rstrip("/")
        self.key = config.gemini_api_key.get_secret_value()

    async def extract(self, client, pdf, before_request):
        if not self.key or not re.fullmatch(r"[A-Za-z0-9._-]{1,120}", self.model):
            raise ProviderFailure("PROVIDER_CONFIGURATION", retry=False)
        payload = {
            "contents": [{"role": "user", "parts": [{"text": PROMPT},
                {"inlineData": {"mimeType": "application/pdf", "data": encode(pdf)}}]}],
            "generationConfig": {"temperature": 0.1, "maxOutputTokens": 8192,
                                 "responseMimeType": "application/json"},
        }
        if before_request:
            await before_request("gemini")
        answer = await request_json(client, f"{self.base}/models/{self.model}:generateContent",
                                    payload, {"x-goog-api-key": self.key})
        try:
            first = answer["candidates"][0]
            if first.get("finishReason") != "STOP":
                raise ProviderFailure("INCOMPLETE_PROVIDER_OUTPUT")
            return json_object("".join(part.get("text", "") for part in first["content"]["parts"]
                                       if not part.get("thought")))
        except (KeyError, IndexError, AttributeError, TypeError) as error:
            raise ProviderFailure("INVALID_PROVIDER_OUTPUT") from error


class Nvidia:
    def __init__(self, config):
        self.model = config.nvidia_model
        self.base = config.nvidia_base_url.rstrip("/")
        self.key = config.nvidia_api_key.get_secret_value()

    async def extract(self, client, images, before_request):
        if not self.key or not re.fullmatch(r"[A-Za-z0-9._/-]{1,180}", self.model):
            raise ProviderFailure("PROVIDER_CONFIGURATION", retry=False)
        content = [{"type": "text", "text": PROMPT}]
        content.extend({"type": "image_url", "image_url": {"url": "data:image/png;base64," + encode(image)}}
                       for image in images)
        payload = {"model": self.model, "messages": [{"role": "user", "content": content}],
                   "temperature": 0, "max_tokens": 4096, "response_format": {"type": "json_object"},
                   "reasoning_effort": "none", "stream": False}
        if before_request:
            await before_request("nvidia")
        answer = await request_json(client, f"{self.base}/chat/completions", payload,
                                    {"Authorization": f"Bearer {self.key}"})
        try:
            first = answer["choices"][0]
            if first.get("finish_reason") != "stop":
                raise ProviderFailure("INCOMPLETE_PROVIDER_OUTPUT")
            content = first["message"]["content"]
            if isinstance(content, str):
                content = re.sub(r"^\s*```(?:json)?\s*|\s*```\s*$", "", content, flags=re.I)
            return json_object(content)
        except (KeyError, IndexError, AttributeError, TypeError) as error:
            raise ProviderFailure("INVALID_PROVIDER_OUTPUT") from error


async def analyze(pdf, config, *, transport=None, sleep=asyncio.sleep, render=pdf_process,
                  before_request=None, on_throttle=None, before_render=None, gemini_503s=0):
    gemini, nvidia = Gemini(config), Nvidia(config)
    provider, model = "gemini", gemini.model
    try:
        # One bounded budget across both providers, decoding, retries and rendering.
        async with asyncio.timeout(160), httpx.AsyncClient(
            timeout=httpx.Timeout(connect=5, read=30, write=15, pool=5),
            transport=transport, trust_env=False, follow_redirects=False,
        ) as client:
            while gemini_503s < 3:
                try:
                    raw = await gemini.extract(client, pdf, before_request)
                    break
                except ProviderFailure as error:
                    if error.status != 503:
                        raise
                    gemini_503s += 1
                    wait = error.retry_after or 0
                    if wait and on_throttle:
                        await on_throttle(provider, wait)
                    if gemini_503s < 3:
                        if wait > 30:
                            error.defer = True
                            raise
                        await sleep(max((5, 10)[gemini_503s - 1], wait))
            else:
                provider, model = "nvidia", nvidia.model
                if before_render:
                    await before_render(provider)
                try:
                    _, images = await asyncio.to_thread(render, pdf, True)
                except Problem as error:
                    raise ProviderFailure("DOCUMENT_UNREADABLE" if error.status == 422
                                          else "RENDER_UNAVAILABLE", retry=error.status != 422) from error
                raw = await nvidia.extract(client, images, before_request)
            data, warnings, language = normalize(raw)
            return {"provider": provider, "model": model, "data": data, "warnings": warnings,
                    "language": language, "requires_review": bool(warnings)}
    except TimeoutError as error:
        if on_throttle:
            await on_throttle(provider, 120)
        timeout = ProviderFailure("PROVIDER_TIMEOUT", provider=provider, model=model, defer=True, retry_after=120)
        timeout.gemini_503s = gemini_503s
        raise timeout from error
    except ExtractionError as error:
        raise ProviderFailure("INVALID_PROVIDER_OUTPUT", provider=provider, model=model) from error
    except ProviderFailure as error:
        error.provider, error.model = provider, model
        if error.status == 429:
            error.retry_after = max(1, error.retry_after if error.retry_after is not None else 60)
            error.defer = True
            if on_throttle:
                await on_throttle(provider, error.retry_after)
        elif not error.defer and ((error.status or 0) >= 500 or error.code in {"PROVIDER_TIMEOUT", "PROVIDER_UNAVAILABLE"}):
            error.retry_after = max(120, error.retry_after or 0)
            error.defer = True
            if on_throttle:
                await on_throttle(provider, error.retry_after)
        error.gemini_503s = gemini_503s
        raise
