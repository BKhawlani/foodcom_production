"""Create a private local .env only when one is absent."""
from pathlib import Path
from secrets import token_urlsafe

path = Path(".env")
template = Path(".env.example").read_text(encoding="utf-8")
try:
    with path.open("x", encoding="utf-8") as output:
        output.write(template.replace("replace_before_start", token_urlsafe(40)))
except FileExistsError:
    raise SystemExit("Existing .env preserved. Review required options against .env.example.") from None
