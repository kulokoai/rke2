"""Bearer check for the published Ollama host.

Cluster callers use http://ollama:11434 and never hit this route. Traefik
forwardAuth calls it for https://ollama.rag.local only. A missing or wrong
key is the same 401. An empty configured key refuses everyone.
"""

from fastapi import APIRouter, Request
from fastapi.responses import Response

from .config import get_settings
from .ollama_edge_key import edge_authorized

router = APIRouter()


@router.api_route(
    "/internal/ollama-edge-auth",
    methods=["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"],
)
async def ollama_edge_auth(request: Request) -> Response:
    settings = get_settings()
    headers = request.headers
    # OpenCode and other OpenAI-compatible clients put the key in Authorization
    # (any Bearer spelling) or in x-api-key / api-key. Traefik must forward
    # those headers; this route still ignores everything else.
    if edge_authorized(
        headers.get("authorization"),
        settings.ollama_edge_api_key,
        headers.get("x-api-key"),
        headers.get("api-key"),
    ):
        return Response(status_code=204)
    return Response(status_code=401)
