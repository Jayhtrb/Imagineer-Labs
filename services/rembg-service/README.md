# rembg background-removal service

FastAPI microservice wrapping [rembg](https://github.com/danielgatis/rembg) (`rembg[new]`), the
ONNX background-removal toolkit. It removes the background from images and returns a transparent
PNG (or the raw alpha mask), with optional alpha matting for cleaner hair / soft edges.

The default model is **`isnet-general-use`** (~179 MB, downloaded on first use).

## Endpoints

| Method | Path            | Body                                                                                                                                                                                              | Returns                                                        |
| ------ | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `GET`  | `/health`       | —                                                                                                                                                                                                 | `{"status":"ok","model":"isnet-general-use"}`                  |
| `POST` | `/remove`       | multipart: `file` (image), optional `model`, `alpha_matting`, `alpha_matting_foreground_threshold` (240), `alpha_matting_background_threshold` (10), `alpha_matting_erode_size` (10), `only_mask` | `image/png` (RGBA cutout, or 8-bit mask with `only_mask=true`) |
| `POST` | `/remove-batch` | multipart: `files` (one or more images), optional `model`, alpha-matting fields                                                                                                                   | `application/zip` of `nobg_<name>.png` files                   |

Non-image uploads to `/remove` are rejected with `400`.

### Examples

```bash
# Single image → transparent PNG
curl -o cutout.png \
  -F "file=@input.jpg;type=image/jpeg" \
  http://127.0.0.1:8080/remove

# Hair / soft edges
curl -o cutout.png \
  -F "file=@portrait.png;type=image/png" \
  -F "alpha_matting=true" \
  -F "alpha_matting_foreground_threshold=240" \
  -F "alpha_matting_background_threshold=10" \
  -F "alpha_matting_erode_size=10" \
  http://127.0.0.1:8080/remove

# Only the alpha mask (grayscale PNG)
curl -o mask.png -F "file=@input.png;type=image/png" -F "only_mask=true" \
  http://127.0.0.1:8080/remove

# Batch → ZIP
curl -o cutouts.zip \
  -F "files=@a.png;type=image/png" \
  -F "files=@b.jpg;type=image/jpeg" \
  http://127.0.0.1:8080/remove-batch
```

Use another rembg session on a per-request basis with `-F "model=u2net"` (the first call for a
model downloads its weights). The health-check default can be changed with the `REMBG_MODEL`
environment variable.

## Run locally

```bash
# One-time: Python 3.11 environment (onnxruntime has no wheels for the host's 3.15 Python)
python3.11 -m venv .venv311
HTTP_PROXY=http://127.0.0.1:8899 HTTPS_PROXY=http://127.0.0.1:8899 \
  .venv311/bin/pip install -r requirements.txt

# Run (sets HOME=/tmp + proxy, starts uvicorn on :8080)
./start-local.sh

curl http://127.0.0.1:8080/health
```

Equivalent manual command:

```bash
cd services/rembg-service
HOME=/tmp XDG_CACHE_HOME=/tmp/cache \
  HTTP_PROXY=http://127.0.0.1:8899 HTTPS_PROXY=http://127.0.0.1:8899 \
  .venv311/bin/python -m uvicorn main:app --host 0.0.0.0 --port 8080
```

### Model cache

rembg 2.x resolves its data directory from `REMBG_HOME`, else `XDG_DATA_HOME/rembg`, else
`~/.rembg`; `U2NET_HOME` is also honoured as a legacy override. With `HOME=/tmp` the weights live
at `/tmp/.rembg/models/isnet-general-use/isnet-general-use.onnx`. (`REMBG_MODEL_DIR` is not read by
this rembg version.)

### Environment variables

| Variable                     | Default                                            | Purpose                                                       |
| ---------------------------- | -------------------------------------------------- | ------------------------------------------------------------- |
| `REMBG_MODEL`                | `isnet-general-use`                                | Default session used by `/health`, `/remove`, `/remove-batch` |
| `REMBG_HOST` / `REMBG_PORT`  | `0.0.0.0` / `8080`                                 | `start-local.sh` bind address                                 |
| `HOME`                       | `start-local.sh` sets `/tmp`                       | Model cache location (`$HOME/.rembg`)                         |
| `XDG_CACHE_HOME`             | `start-local.sh` sets `/tmp/cache`                 | Alternative cache root                                        |
| `REMBG_HOME`                 | —                                                  | Explicit rembg data root (overrides `HOME/.rembg`)            |
| `HTTP_PROXY` / `HTTPS_PROXY` | set by `start-local.sh` to `http://127.0.0.1:8899` | Needed on this host for model download / pip                  |

## Docker

```bash
docker build -t imagineer-rembg services/rembg-service
docker run --rm -p 8080:8080 imagineer-rembg
```

The image uses `python:3.11-slim`, installs `requirements.txt` and runs uvicorn on port 8080.
Weights download on first request; mount a volume or bake them into the image for offline use
(`U2NET_HOME`/`REMBG_HOME`).

## Verified on this host

- `GET /health` → `200 {"status":"ok","model":"isnet-general-use"}`
- `POST /remove` on a 200×200 PNG → `200`, 4,495-byte 200×200 RGBA PNG with alpha range 0–255
- `POST /remove` with `alpha_matting=true` → `200` RGBA PNG
- `POST /remove` with `only_mask=true` → `200` 8-bit grayscale PNG
- `POST /remove` with a non-image content type → `400 {"detail":"File must be an image"}`
- `POST /remove-batch` with two images → `200` ZIP containing `nobg_<name>.png` entries
- Model cache: `/tmp/.rembg/models/isnet-general-use/isnet-general-use.onnx` (178,648,008 bytes)
- Python 3.11 venv with `rembg 2.0.93`, `onnxruntime 1.23.2`, `uvicorn 0.58.0`

## Platform notes

- The service runs on **port 8080** (`http://127.0.0.1:8080`). Start it with `./start-local.sh`.
- The Imagineer web app is not yet calling `/remove` directly; the service is standalone and ready
  for callers (agent tools, asset pipeline, batch jobs). See `docs/VIDEO_TOOLS.md` for the
  platform runbook.
- This host's sandbox has no working system DNS for spawned processes; PyPI, rembg model downloads
  and `uvicorn` installation go through the local proxy at `http://127.0.0.1:8899`.
