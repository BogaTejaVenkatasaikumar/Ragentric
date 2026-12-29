import time
from typing import List, Dict, Optional, Any
from app.providers.base import AIProviderBase, AIResponse
from app.providers.fallback_provider import LocalDeterministicProvider
from app.core.config import settings

class OpenAIProvider(AIProviderBase):
    def __init__(self, api_key: Optional[str] = None, model: Optional[str] = None):
        self.api_key = api_key or settings.OPENAI_API_KEY
        self.model = model or settings.OPENAI_MODEL
        self.fallback = LocalDeterministicProvider()
        self.client = None
        self.async_client = None
        self.last_stream_meta: Optional[Dict[str, Any]] = None
        if self.api_key and not self.api_key.startswith("sk-dummy") and len(self.api_key) > 10:
            try:
                from openai import OpenAI, AsyncOpenAI
                self.client = OpenAI(api_key=self.api_key)
                self.async_client = AsyncOpenAI(api_key=self.api_key)
            except Exception:
                self.client = None
                self.async_client = None

    def _build_payload(
        self,
        system_prompt: str,
        messages: List[Dict[str, str]],
        context_sources: List[Dict[str, str]],
        fallback_message: str,
        escalation_contact: Optional[str],
    ) -> List[Dict[str, str]]:
        if context_sources:
            context_text = "\n\n--- APPROVED COMPANY KNOWLEDGE ---\n"
            for i, src in enumerate(context_sources, 1):
                context_text += f"[{i}] {src.get('title')}: {src.get('snippet')}\n"
            context_text += "--- END KNOWLEDGE ---\n"
        else:
            context_text = "\n\n(No specific company knowledge found for this query.)\n"

        full_system_prompt = (
            f"{system_prompt}\n"
            f"{context_text}\n"
            f"CRITICAL ANTI-HALLUCINATION RULES:\n"
            f"1. Answer ONLY using the facts explicitly stated in the approved company knowledge above.\n"
            f"2. Never invent, extrapolate, or introduce external facts, prices, policies, or guarantees.\n"
            f"3. If the answer cannot be verified from the knowledge, state strictly: '{fallback_message}'"
        )
        if escalation_contact and not context_sources:
            full_system_prompt += f" and invite them to reach out directly to: {escalation_contact}"

        conversation_payload = [{"role": "system", "content": full_system_prompt}]
        for m in messages:
            conversation_payload.append({"role": m["role"], "content": m["content"]})
        return conversation_payload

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
        # If client is not configured, use local grounded provider
        if not self.client:
            return self.fallback.generate_chat_response(
                system_prompt=system_prompt,
                messages=messages,
                context_sources=context_sources,
                fallback_message=fallback_message,
                escalation_contact=escalation_contact,
                max_output_tokens=max_output_tokens,
                route_mode=route_mode,
            )

        start_time = time.time()
        conversation_payload = self._build_payload(
            system_prompt, messages, context_sources, fallback_message, escalation_contact
        )

        try:
            response = self.client.chat.completions.create(
                model=self.model,
                messages=conversation_payload,
                temperature=0.0,
                max_tokens=max_output_tokens
            )
            content = response.choices[0].message.content or ""
            prompt_tokens = response.usage.prompt_tokens if response.usage else 0
            completion_tokens = response.usage.completion_tokens if response.usage else 0
            # GPT-4o-mini price estimation: $0.15/1M input, $0.60/1M output
            estimated_cost = (prompt_tokens * 0.00000015) + (completion_tokens * 0.00000060)
            latency = int((time.time() - start_time) * 1000)

            return AIResponse(
                content=content,
                input_tokens=prompt_tokens,
                output_tokens=completion_tokens,
                model=self.model,
                latency_ms=latency,
                estimated_cost=estimated_cost
            )
        except Exception:
            # Fall back to local grounded engine if OpenAI API network or quota error occurs
            return self.fallback.generate_chat_response(
                system_prompt=system_prompt,
                messages=messages,
                context_sources=context_sources,
                fallback_message=fallback_message,
                escalation_contact=escalation_contact,
                max_output_tokens=max_output_tokens,
                route_mode=route_mode,
            )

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
        """Native token streaming via OpenAI Chat Completions (stream=True)."""
        if not self.client:
            resp = self.fallback.generate_chat_response(
                system_prompt=system_prompt,
                messages=messages,
                context_sources=context_sources,
                fallback_message=fallback_message,
                escalation_contact=escalation_contact,
                max_output_tokens=max_output_tokens,
                route_mode=route_mode,
            )
            yield resp.content
            return

        conversation_payload = self._build_payload(
            system_prompt, messages, context_sources, fallback_message, escalation_contact
        )
        streamed_any = False
        try:
            stream = self.client.chat.completions.create(
                model=self.model,
                messages=conversation_payload,
                temperature=0.0,
                max_tokens=max_output_tokens,
                stream=True,
                stream_options={"include_usage": True},
            )
            for chunk in stream:
                if getattr(chunk, "usage", None):
                    in_t = chunk.usage.prompt_tokens or 0
                    out_t = chunk.usage.completion_tokens or 0
                    self.last_stream_meta = {
                        "model": self.model,
                        "input_tokens": in_t,
                        "output_tokens": out_t,
                        "estimated_cost": (in_t * 0.00000015) + (out_t * 0.00000060),
                    }
                if getattr(chunk, "choices", None):
                    delta = chunk.choices[0].delta
                    text_piece = getattr(delta, "content", None)
                    if text_piece:
                        streamed_any = True
                        yield text_piece
        except Exception:
            if not streamed_any:
                resp = self.fallback.generate_chat_response(
                    system_prompt=system_prompt,
                    messages=messages,
                    context_sources=context_sources,
                    fallback_message=fallback_message,
                    escalation_contact=escalation_contact,
                    max_output_tokens=max_output_tokens,
                    route_mode=route_mode,
                )
                yield resp.content

    async def generate_chat_response_stream_async(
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
        """Async native token streaming via AsyncOpenAI."""
        if not self.async_client:
            resp = self.fallback.generate_chat_response(
                system_prompt=system_prompt,
                messages=messages,
                context_sources=context_sources,
                fallback_message=fallback_message,
                escalation_contact=escalation_contact,
                max_output_tokens=max_output_tokens,
                route_mode=route_mode,
            )
            yield resp.content
            return

        conversation_payload = self._build_payload(
            system_prompt, messages, context_sources, fallback_message, escalation_contact
        )
        streamed_any = False
        try:
            stream = await self.async_client.chat.completions.create(
                model=self.model,
                messages=conversation_payload,
                temperature=0.0,
                max_tokens=max_output_tokens,
                stream=True,
                stream_options={"include_usage": True},
            )
            async for chunk in stream:
                if getattr(chunk, "usage", None):
                    in_t = chunk.usage.prompt_tokens or 0
                    out_t = chunk.usage.completion_tokens or 0
                    self.last_stream_meta = {
                        "model": self.model,
                        "input_tokens": in_t,
                        "output_tokens": out_t,
                        "estimated_cost": (in_t * 0.00000015) + (out_t * 0.00000060),
                    }
                if getattr(chunk, "choices", None):
                    delta = chunk.choices[0].delta
                    text_piece = getattr(delta, "content", None)
                    if text_piece:
                        streamed_any = True
                        yield text_piece
        except Exception:
            if not streamed_any:
                resp = self.fallback.generate_chat_response(
                    system_prompt=system_prompt,
                    messages=messages,
                    context_sources=context_sources,
                    fallback_message=fallback_message,
                    escalation_contact=escalation_contact,
                    max_output_tokens=max_output_tokens,
                    route_mode=route_mode,
                )
                yield resp.content
