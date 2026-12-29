from abc import ABC, abstractmethod
from typing import List, Dict, Any, Optional
from pydantic import BaseModel

class AIResponse(BaseModel):
    content: str
    input_tokens: int = 0
    output_tokens: int = 0
    model: str = "default"
    latency_ms: int = 0
    estimated_cost: float = 0.0

class AIProviderBase(ABC):
    @abstractmethod
    def generate_chat_response(
        self,
        system_prompt: str,
        messages: List[Dict[str, str]],
        context_sources: List[Dict[str, str]],
        fallback_message: str,
        escalation_contact: Optional[str] = None,
        max_output_tokens: int = 900,
        route_mode: str = "fast",
        **kwargs: Any,
    ) -> AIResponse:
        pass

    def generate_chat_response_stream(
        self,
        system_prompt: str,
        messages: List[Dict[str, str]],
        context_sources: List[Dict[str, str]],
        fallback_message: str,
        escalation_contact: Optional[str] = None,
        max_output_tokens: int = 900,
        route_mode: str = "fast",
        **kwargs: Any,
    ):
        """Default fallback stream: yields full response as single chunk."""
        resp = self.generate_chat_response(
            system_prompt=system_prompt,
            messages=messages,
            context_sources=context_sources,
            fallback_message=fallback_message,
            escalation_contact=escalation_contact,
            max_output_tokens=max_output_tokens,
            route_mode=route_mode,
            **kwargs,
        )
        yield resp.content
