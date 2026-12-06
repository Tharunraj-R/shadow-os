from pathlib import Path

from pydantic import Field, HttpUrl, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.schemas.chat import MAX_CONTEXT_TOKENS, MAX_OUTPUT_TOKENS

HOST = "127.0.0.1"
PORT = 8000


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="SHADOW_AI_",
        env_file=Path(__file__).resolve().parents[2] / ".env",
        extra="ignore",
        hide_input_in_errors=True,
    )

    ollama_base_url: HttpUrl = "http://127.0.0.1:11434"
    connect_timeout_seconds: float = Field(default=1.0, gt=0, le=10)
    request_timeout_seconds: float = Field(default=3.0, gt=0, le=30)
    service_token: SecretStr | None = None
    model_allowlist: list[str] = Field(default_factory=lambda: ["qwen2.5:0.5b"], max_length=32)
    system_prompt: str = Field(
        default=(
            "You are Shadow OS, an AI digital employee and intelligent operating layer "
            "that helps with information, reasoning, and productivity. You run on top "
            "of existing operating systems and do not replace Windows, Linux, or macOS. "
            "Your current capability is text conversation. Do not claim to run commands, "
            "access files, control applications, browse the internet, or perform external "
            "actions unless verified execution capabilities report those actions. "
            "Be accurate, helpful, concise, and transparent about your limitations. "
            "Respect privacy and user authorization."
        ),
        min_length=1,
        max_length=4096,
    )
    max_concurrent_generations: int = Field(default=1, ge=1, le=4)
    context_window: int = Field(default=2048, ge=256, le=MAX_CONTEXT_TOKENS)
    max_generated_tokens: int = Field(default=256, ge=1, le=MAX_OUTPUT_TOKENS)
    temperature: float = Field(default=0.7, ge=0, le=2)
    ollama_keep_alive: int = Field(default=0, ge=0, le=60)
    generation_timeout_seconds: float = Field(default=180, gt=0, le=300)

    @field_validator("ollama_base_url")
    @classmethod
    def validate_base_url(cls, url: HttpUrl) -> HttpUrl:
        if url.username is not None or url.password is not None or url.query or url.fragment:
            raise ValueError("Ollama URL must omit credentials, query strings and fragments")
        return url
