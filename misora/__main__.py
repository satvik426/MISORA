import os

os.environ.setdefault("DO_NOT_TRACK", "1")

import uvicorn

from .server import HOST, PORT, app

uvicorn.run(app, host=HOST, port=PORT, log_level="info")
