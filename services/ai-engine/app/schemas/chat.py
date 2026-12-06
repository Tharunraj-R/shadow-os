from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

MAX_BODY_BYTES = 64 * 1024
MAX_CONTEXT_TOKENS = 4096
MAX_OUTPUT_TOKENS = 1024


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, hide_input_in_errors=True)


class Message(StrictModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=4096)

    @field_validator("content")
    @classmethod
    def require_text(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Message content must contain text")
        value.encode("utf-8")
        return value


class GenerationOptions(StrictModel):
    temperature: float | None = Field(default=None, ge=0, le=2)
    context_window: int | None = Field(default=None, ge=256, le=MAX_CONTEXT_TOKENS)
    max_tokens: int | None = Field(default=None, ge=1, le=MAX_OUTPUT_TOKENS)


class ChatRequest(StrictModel):
    provider: str = Field(default="ollama", min_length=1, max_length=64)
    model: str = Field(default="qwen2.5:0.5b", min_length=1, max_length=128)
    messages: list[Message] = Field(min_length=1, max_length=32)
    approval_reference: str | None = Field(
        default=None, min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_-]+$"
    )
    options: GenerationOptions = Field(default_factory=GenerationOptions)

    @model_validator(mode="after")
    def validate_history(self) -> "ChatRequest":
        if self.messages[-1].role != "user":
            raise ValueError("The final message must have the user role")
        if sum(len(message.content.encode("utf-8")) for message in self.messages) > 16_384:
            raise ValueError("Conversation content exceeds 16384 UTF-8 bytes")
        return self


class AssistantMessage(BaseModel):
    role: Literal["assistant"] = "assistant"
    content: str


class TokenUsage(BaseModel):
    prompt_tokens: int | None = None
    completion_tokens: int | None = None


class ChatResult(BaseModel):
    request_id: str
    provider: str
    model: str
    message: AssistantMessage
    status: Literal["completed"] = "completed"
    finish_reason: str | None
    usage: TokenUsage | None
    generation_duration_ms: float
