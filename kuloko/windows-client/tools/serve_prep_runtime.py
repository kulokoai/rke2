"""WP-RT1 test harness: serve a local folder exactly as the appliance serves
its workstation runtime, with the appliance's OWN router
(backend/kuloko_api/routers/prep_runtime.py) - not a copy of its rules.

  python tools/serve_prep_runtime.py <installer-dir> [port] [cert.pem key.pem]

With a certificate and key it serves HTTPS, which an installed (release) app
requires (windows-client\test-installed-runtime.bat).

<installer-dir> stands in for the appliance's /mnt/data/shared/rag-files/
installer: the runtime is read from <installer-dir>/runtime/. Loopback only.
windows-client\test-runtime.bat drives it.
"""

import os
import sys
from pathlib import Path

installer_dir = Path(sys.argv[1]).resolve()
port = int(sys.argv[2]) if len(sys.argv) > 2 else 8765
os.environ["KULOKO_INSTALLER_DIR"] = str(installer_dir)
# Settings insists on these; nothing here connects to a database or Redis.
os.environ.setdefault("KULOKO_PG_APP_PASSWORD", "unused-by-the-runtime-routes")
os.environ.setdefault("KULOKO_REDIS_PASSWORD", "unused-by-the-runtime-routes")
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))

import uvicorn  # noqa: E402
from fastapi import FastAPI  # noqa: E402

from kuloko_api import __version__  # noqa: E402
from kuloko_api.build_info import API_LEVEL  # noqa: E402
from kuloko_api.routers import prep_runtime  # noqa: E402

app = FastAPI()
app.include_router(prep_runtime.router)


# The installed desktop asks this before it shows anything (RELEASING.md §2);
# without it the window says the appliance is too old. Same answer as main.py.
@app.get("/api/version")
async def version() -> dict:
    return {"version": __version__, "api_level": API_LEVEL}
tls = {"ssl_certfile": sys.argv[3], "ssl_keyfile": sys.argv[4]} if len(sys.argv) > 4 else {}
scheme = "https" if tls else "http"
print(f"Serving {installer_dir / 'runtime'} as the appliance would, on {scheme}://127.0.0.1:{port}")
uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning", **tls)
