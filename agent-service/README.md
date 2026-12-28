# Meeting agent service

Install dependencies and start this service from this directory:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
uvicorn agent:app --host 0.0.0.0 --port 8000
```

Create `agent-service/.env` with `STREAM_API_KEY`, `STREAM_API_SECRET`, and
`GOOGLE_API_KEY`. The Google key is used by the Gemini voice agent.

The Next.js webhook calls this service at `AGENT_SERVICE_URL`, which defaults to
`http://127.0.0.1:8000` for local development. If Next.js is hosted separately,
set `AGENT_SERVICE_URL` to a URL it can reach; `localhost` on a hosted Next.js
server points to that server, not your development machine.

The Next.js app uses `GEMINI_API_KEY` for meeting summaries and post-meeting
chat responses. Gemini API usage is subject to Google's free-tier quotas.
