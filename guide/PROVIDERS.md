# Providers

List them with `rylow provider list` and check one with `rylow provider test <id>`. Check stored credentials with `rylow auth status`.

**Not verified:** no real provider call was made while Rylow was repaired. The request formats are tested against scripted streams only.

## Giving Rylow a key

Order of lookup: command flag, environment variable, OS keychain, then a `0600` file under `~/.rylow/` (or `$RYLOW_HOME`). The keychain needs the optional `@napi-rs/keyring` package; without it Rylow says so and uses the file.

```bash
rylow auth login openai    # or /login inside Rylow
rylow auth status
rylow auth logout openai
```

## Cloud providers

| Provider id | Environment variable |
| --- | --- |
| `openai` | `OPENAI_API_KEY` |
| `anthropic` | `ANTHROPIC_API_KEY` |
| `google` | `GEMINI_API_KEY` |
| `deepseek` | `DEEPSEEK_API_KEY` |
| `xai` | `XAI_API_KEY` |
| `mistral` | `MISTRAL_API_KEY` |
| `qwen` | `DASHSCOPE_API_KEY` |
| `moonshot` | `MOONSHOT_API_KEY` |
| `zai` | `ZAI_API_KEY` |
| `groq` | `GROQ_API_KEY` |
| `together` | `TOGETHER_API_KEY` |
| `fireworks` | `FIREWORKS_API_KEY` |
| `cerebras` | `CEREBRAS_API_KEY` |
| `openrouter` | `OPENROUTER_API_KEY` |

Pick a model with `/model` or `/model <provider>/<model-id>`. `rylow model list` shows the catalog; `rylow model refresh` updates it.

## Local providers

None of these were run against a real server.

- **Ollama** (`ollama`, `http://localhost:11434`): start the server and pull a model. Rylow streams through the native `/api/chat` endpoint and sends `options.num_ctx` (default 32768); the context window Rylow assumes is the smaller of the model's real context length and `num_ctx`. `OLLAMA_API_KEY` is only for Ollama Cloud.
- **LM Studio** (`lmstudio`, `http://localhost:1234/v1`): enable the local server in LM Studio and load a model.
- **llama.cpp** (`llamacpp`, `http://localhost:8080/v1`): start `llama-server` with `--jinja`, otherwise tool calling does not work (`rylow provider test llamacpp` repeats this hint).
- **vLLM** (`vllm`, `http://localhost:8000/v1`): start the OpenAI-compatible server; tool calling depends on how it was started.

## Custom endpoints

Any OpenAI-compatible server can be added through the settings file; see `CONFIG.md`.
