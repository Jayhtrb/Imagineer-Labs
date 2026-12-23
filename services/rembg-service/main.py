from fastapi import FastAPI, File, UploadFile, Form, HTTPException
from fastapi.responses import StreamingResponse, JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from rembg import remove, new_session
from PIL import Image
import io
import os

app = FastAPI(title="rembg background removal service")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

DEFAULT_MODEL = os.getenv("REMBG_MODEL", "isnet-general-use")
_session = None

def get_session():
    global _session
    if _session is None:
        _session = new_session(DEFAULT_MODEL)
    return _session

@app.get("/health")
async def health():
    return {"status": "ok", "model": DEFAULT_MODEL}

@app.post("/remove")
async def remove_background(
    file: UploadFile = File(...),
    model: str = Form(None),
    alpha_matting: bool = Form(False),
    alpha_matting_foreground_threshold: int = Form(240),
    alpha_matting_background_threshold: int = Form(10),
    alpha_matting_erode_size: int = Form(10),
    only_mask: bool = Form(False),
):
    if not file.content_type or not file.content_type.startswith("image/"):
        raise HTTPException(status_code=400, detail="File must be an image")

    try:
        contents = await file.read()
        input_img = Image.open(io.BytesIO(contents))
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Invalid image: {e}")

    session = get_session()
    if model and model != os.getenv("REMBG_MODEL", "isnet-general-use"):
        session = new_session(model)

    try:
        output = remove(
            input_img,
            session=session,
            alpha_matting=alpha_matting,
            alpha_matting_foreground_threshold=alpha_matting_foreground_threshold,
            alpha_matting_background_threshold=alpha_matting_background_threshold,
            alpha_matting_erode_size=alpha_matting_erode_size,
            only_mask=only_mask,
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Background removal failed: {e}")

    out_bytes = io.BytesIO()
    output.save(out_bytes, format="PNG")
    out_bytes.seek(0)

    return StreamingResponse(out_bytes, media_type="image/png", headers={
        "Content-Disposition": f'inline; filename="nobg_{file.filename}.png"'
    })

@app.post("/remove-batch")
async def remove_background_batch(
    files: list[UploadFile] = File(...),
    model: str = Form(None),
    alpha_matting: bool = Form(False),
    alpha_matting_foreground_threshold: int = Form(240),
    alpha_matting_background_threshold: int = Form(10),
    alpha_matting_erode_size: int = Form(10),
):
    import zipfile

    session = get_session()
    if model and model != os.getenv("REMBG_MODEL", "isnet-general-use"):
        session = new_session(model)

    zip_buffer = io.BytesIO()
    with zipfile.ZipFile(zip_buffer, "w", zipfile.ZIP_DEFLATED) as zf:
        for file in files:
            if not file.content_type or not file.content_type.startswith("image/"):
                continue
            try:
                contents = await file.read()
                input_img = Image.open(io.BytesIO(contents))
                output = remove(
                    input_img,
                    session=session,
                    alpha_matting=alpha_matting,
                    alpha_matting_foreground_threshold=alpha_matting_foreground_threshold,
                    alpha_matting_background_threshold=alpha_matting_background_threshold,
                    alpha_matting_erode_size=alpha_matting_erode_size,
                )
                out_bytes = io.BytesIO()
                output.save(out_bytes, format="PNG")
                out_bytes.seek(0)
                name = f"nobg_{file.filename.rsplit('.', 1)[0]}.png"
                zf.writestr(name, out_bytes.read())
            except Exception:
                continue

    zip_buffer.seek(0)
    return StreamingResponse(zip_buffer, media_type="application/zip", headers={
        "Content-Disposition": 'attachment; filename="nobg_batch.zip"'
    })
