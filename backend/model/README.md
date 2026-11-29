# AskSight Model

Model code for AskSight’s visual question answering assistant. The current runtime path uses **Qwen3-VL-4B-Instruct** with assistive prompts, image-quality gating, and optional QLoRA fine-tuning.

## What’s in this package

| Path | Purpose |
|---|---|
| `asksight_model/qwen3_vl_engine.py` | Loads Qwen3-VL (full model or LoRA adapter), runs image-quality gate, routes describe/question mode, generates answer |
| `asksight_model/accessibility.py` | System prompts, request routing, TTS text cleanup, generation defaults |
| `asksight_model/vision_gate.py` | OpenCV checks for dark/blurred/unusable images before inference |
| `asksight_model/service.py` | Service wrapper used by backend/local inference |
| `asksight_model/train_qlora.py` | QLoRA training script |
| `notebooks/finetune_qwen3_vl_qlora.ipynb` | Kaggle/Colab notebook for QLoRA fine-tuning |
| `tests/test_qwen3_vl.py` | Model/service tests |

## Runtime behavior

`Qwen3VLAssistiveModel.predict(image, question)`:

1. Validates image input and converts to RGB.
2. Runs OpenCV quality gate; returns a clear retake message if image is too dark/blurry/unusable.
3. Routes prompt mode:
   - empty question → **Describe mode**
   - non-empty question → **Question mode**
4. Builds chat messages, runs deterministic generation (`do_sample=False`).
5. Cleans Markdown/symbol wrappers for TTS-friendly plain text.

## Checkpoint formats

`ASKSIGHT_MODEL_CHECKPOINT` / engine `model_id` can point to:

- A Hugging Face model id, e.g. `Qwen/Qwen3-VL-4B-Instruct`
- A local full-model directory
- A local **LoRA adapter directory** containing `adapter_config.json`

For adapter directories, the engine reads `base_model_name_or_path` from adapter config, loads the base model, then attaches the adapter.

## Fine-tuning (QLoRA notebook)

Use `notebooks/finetune_qwen3_vl_qlora.ipynb` on Kaggle or Google Colab with a **T4 or newer** GPU (compute capability >= 7.5 required for 4-bit bitsandbytes).

### Notebook defaults

- Base model: `Qwen/Qwen3-VL-4B-Instruct`
- Datasets: VizWiz-VQA, TextVQA, DocVQA (auto-discovered under `ASKSIGHT_DATA_DIR`)
- QLoRA: rank 16, alpha 32, dropout 0.05
- Training: 3 epochs, batch 2, grad accum 8, lr 2e-4, cosine, bf16/fp16 auto-detected
- Cap: `MAX_SAMPLES=7500`, `MAX_EVAL_SAMPLES=500`

### What the notebook fixes/does

- Installs compatible deps (`transformers>=4.57.0`, peft, bitsandbytes, accelerate).
- Guards unsupported GPUs/P100 and selects bf16/fp16 automatically.
- Masks prompt/image tokens in labels; trains only assistant answer tokens.
- Uses a multimodal collator for variable-length text and variable patch counts.
- Deduplicates overlapping annotation records.
- Holds val split out of training when available; computes eval loss and keeps best epoch.
- Saves adapter + processor + `training_meta.json` to `OUTPUT_DIR`.

### Output

Training produces `checkpoints/asksight-v1/` (or your `OUTPUT_DIR`) containing adapter weights and processor/config files. Copy this folder to persistent storage before the notebook session ends.

## Deploying a fine-tuned checkpoint

### Option A: Hugging Face Space (recommended with AWS free-tier backend)

1. Upload checkpoint to HF Space or a HF model repo the Space loads.
2. In Space code, load base + adapter:

```python
from peft import PeftConfig, PeftModel
from transformers import AutoProcessor, Qwen3VLForConditionalGeneration

adapter_dir = "asksight-v1"
base = PeftConfig.from_pretrained(adapter_dir).base_model_name_or_path
processor = AutoProcessor.from_pretrained(adapter_dir)
model = Qwen3VLForConditionalGeneration.from_pretrained(base, ...)
model = PeftModel.from_pretrained(model, adapter_dir)
```

3. Keep the Space Gradio `/answer` API compatible with backend proxy.
4. Set backend env:

```env
ASKSIGHT_HF_SPACE_URL="https://your-space.hf.space"
ASKSIGHT_MODEL_CHECKPOINT=""
```

### Option B: Local GPU host

```env
ASKSIGHT_HF_SPACE_URL=""
ASKSIGHT_MODEL_CHECKPOINT="/absolute/path/to/asksight-v1"
```

Install model deps (`pip install -e .` in `backend/model`) and ensure the host GPU supports the chosen quantization path.

## Local dev checks

```bash
cd backend/model
.venv/bin/pytest -q
.venv/bin/ruff check .
.venv/bin/ruff format --check .
```

Tests should avoid downloading large production checkpoints; use small fixtures/mocks where possible.
