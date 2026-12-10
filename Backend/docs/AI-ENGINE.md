# AI engine

The worker reads and hashes the private canonical PDF. Gemini receives the PDF and extraction prompt. The adapter validates structured JSON and finish status and ignores thought parts. For HTTP 503 it makes up to three attempts with five- and ten-second delays, subject to total deadline and applicable provider delay. After the final 503 it derives page images server-side for NVIDIA. Other decisions follow classified worker retries.

The PDF subprocess enforces Linux seccomp, CPU and address-space limits and a parent timeout. It denies creation of network sockets, opening files after imports, child process creation and new program execution. It bounds PDF size, pages, complexity, dimensions and PNG aggregate. Client images affect the legacy fingerprint only. The renderer is a structural validation boundary. Production malware scanning and sandbox validation still require acceptance.

Normalization preserves original Arabic/English, transliterates Arabic/Persian digits in phones and numeric values, retains partial dates and separates absent arrays from empty arrays. Unsupported or invalid values receive warning labels and usable flagged results require review. Model instructions have no tool access. Applicant intake data remains independent.

Secrets and provider models are environmental. Host allowlist and no redirects limit provider egress. Per-operation timeouts and a total deadline bound the request chain. No raw provider output or PDF content is logged. AI mode defaults off. Synthetic tests inject HTTPX mock transports.
