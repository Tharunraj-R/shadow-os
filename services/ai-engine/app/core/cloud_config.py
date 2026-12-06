import re
from typing import Literal

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.core.config import Settings

CLOUD_NAMES = ("gemini", "groq", "huggingface", "claude", "openai", "openrouter")
MODEL_PATTERN = re.compile(
    r"[A-Za-z0-9][A-Za-z0-9_.-]*(?:/[A-Za-z0-9][A-Za-z0-9_.-]*)?(?::[a-z0-9-]+)?"
)


class CloudSettings(BaseSettings):
    model_config = SettingsConfigDict(**Settings.model_config)

    routing_policy: Literal["local_only", "local_first_approval", "manual"] = (
        "local_first_approval"
    )
    privacy_mode: bool = True
    cloud_enabled: bool = False
    cloud_max_requests_per_minute: int = Field(5, ge=1, le=1000)
    cloud_max_requests_per_day: int = Field(50, ge=1, le=100000)
    cloud_max_output_tokens: int = Field(512, ge=1, le=1024)
    cloud_max_input_bytes: int = Field(20480, ge=1, le=65536)
    cloud_max_concurrent_requests: int = Field(1, ge=1, le=16)
    cloud_request_timeout_seconds: float = Field(60, gt=0, le=300)


class CloudProviderSettings(BaseSettings):
    model_config = SettingsConfigDict(**Settings.model_config)

    enabled: bool = False
    api_key: SecretStr = SecretStr("")
    default_model: str = ""
    model_allowlist: list[str] = Field(default_factory=list, max_length=32)
    downstream_provider: str = ""

    @field_validator("model_allowlist")
    @classmethod
    def validate_catalog(cls, models: list[str]) -> list[str]:
        if len(set(models)) != len(models) or any(
            len(model) > 128
            or not MODEL_PATTERN.fullmatch(model)
            or model.lower().split(":")[0].split("/")[-1] in {"auto", "router"}
            for model in models
        ):
            raise ValueError("Invalid model catalog")
        return models

    @field_validator("downstream_provider")
    @classmethod
    def validate_downstream(cls, value: str) -> str:
        if value and not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,63}", value):
            raise ValueError("Invalid downstream provider")
        return value

    @model_validator(mode="after")
    def validate_default(self) -> "CloudProviderSettings":
        if self.default_model and self.default_model not in self.model_allowlist:
            raise ValueError("Default model must appear in its catalog")
        return self

    @property
    def configured(self) -> bool:
        key = self.api_key.get_secret_value()
        return bool(
            self.model_allowlist and key and all(33 <= ord(char) <= 126 for char in key)
        )
