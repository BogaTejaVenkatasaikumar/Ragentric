import re
import time
from typing import List, Dict, Optional, Any
from app.providers.base import AIProviderBase, AIResponse


class LocalDeterministicProvider(AIProviderBase):
    """
    Built-in intelligent support provider for local development, testing,
    and environments where cloud AI quotas are exceeded.
    Extracts relevant grounded sentences from uploaded documents and synthesizes
    complete, clean, fully-formed responses without truncation.
    """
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
        start_time = time.time()
        user_message = messages[-1]["content"] if messages else ""
        user_lower = user_message.lower().strip()

        # Check for friendly greetings
        greetings = ["hi", "hello", "hey", "good morning", "good afternoon", "greetings"]
        if any(user_lower == g or user_lower.startswith(g + " ") or user_lower.startswith(g + "!") for g in greetings) and len(user_lower.split()) <= 4:
            content = (
                "Hello! I am your AI Support Assistant.\n\n"
                "I am here to assist you with:\n"
                "• Product & service information from verified documentation\n"
                "• Company guidelines, procedures, and hours\n"
                "• Direct customer support email when needed\n\n"
                "What can I help you with today?"
            )
            latency = int((time.time() - start_time) * 1000)
            return AIResponse(
                content=content,
                input_tokens=len(user_message.split()) * 2,
                output_tokens=len(content.split()) * 2,
                model="agentforge-local-grounded",
                latency_ms=latency,
                estimated_cost=0.0
            )

        # Check if we have matching context
        if not context_sources:
            content = fallback_message
            if escalation_contact and escalation_contact not in content:
                content += f"\n\n**Customer Support:**\nFeel free to email our support team at: {escalation_contact}."
            latency = int((time.time() - start_time) * 1000)
            return AIResponse(
                content=content,
                input_tokens=len(user_message.split()) * 2,
                output_tokens=len(content.split()) * 2,
                model="agentforge-local-grounded",
                latency_ms=latency,
                estimated_cost=0.0
            )

        # Live product catalog formatting
        product_sources = [src for src in context_sources if src.get("source_type") == "product"]
        if product_sources:
            lines = []
            for idx, src in enumerate(product_sources[:3], 1):
                snippet = (src.get("snippet") or "").strip()
                title = re.sub(r"^\[P\d+\]\s*", "", src.get("title") or "Product").strip()
                price_m = re.search(r"Price:\s*([^\n|]+)", snippet)
                stock_m = re.search(r"Stock:\s*([^\n|]+)", snippet)
                var_m = re.search(r"Variants:\s*([^\n|]+)", snippet)
                desc_m = re.search(r"Description:\s*([^\n]+)", snippet)
                price_str = price_m.group(1).strip() if price_m else ""
                stock_str = stock_m.group(1).strip() if stock_m else ""
                var_str = f" Variants: {var_m.group(1).strip()}." if var_m else ""
                desc_str = f" {desc_m.group(1).strip()}" if desc_m else ""
                if idx == 1:
                    lines.append(
                        f"**{title}**{(' — ' + price_str) if price_str else ''}"
                        f"{(' (' + stock_str + ')') if stock_str else ''}.{desc_str}{var_str}"
                    )
                else:
                    lines.append(f"- **{title}**{(' — ' + price_str) if price_str else ''}{(' (' + stock_str + ')') if stock_str else ''}")
            tags = ",".join(f"P{i}" for i in range(1, min(len(product_sources), 4) + 1))
            content = "\n".join(lines).strip() + f"\n[[PRODUCTS:{tags}]]"
            latency = int((time.time() - start_time) * 1000)
            return AIResponse(
                content=content,
                input_tokens=len(user_message.split()) * 2 + 120,
                output_tokens=len(content.split()) * 2,
                model="agentforge-local-grounded",
                latency_ms=latency,
                estimated_cost=0.0,
            )

        # Web research formatting
        is_web_research = any(src.get("source_type") == "web_research" for src in context_sources)
        if is_web_research:
            bullets = []
            for src in context_sources[:4]:
                title = src.get("title", "External Web Source")
                snippet = src.get("snippet", "").strip()
                url = src.get("url", "")
                link_text = f" — [View Source]({url})" if url else ""
                bullets.append(f"• **{title}**: {snippet}{link_text}")
            content = "Based on external web research:\n\n" + "\n\n".join(bullets)
            if escalation_contact:
                content += f"\n\nNeed more information? Contact our team at: {escalation_contact}."
            latency = int((time.time() - start_time) * 1000)
            return AIResponse(
                content=content,
                input_tokens=len(user_message.split()) * 2 + 200,
                output_tokens=len(content.split()) * 2,
                model="agentforge-local-grounded",
                latency_ms=latency,
                estimated_cost=0.0
            )

        # Synthesize clean, coherent answer from knowledge passages
        stop_words = {"what", "this", "about", "how", "the", "and", "for", "with", "from", "that", "are", "you", "can", "tell"}
        q_words = set(re.findall(r'[a-zA-Z0-9]{3,}', user_lower)) - stop_words

        INCOMPLETE_ENDINGS = {
            "and", "or", "of", "the", "a", "an", "with", "in", "on", "at", "to", "for",
            "by", "from", "as", "into", "through", "during", "including", "such", "that",
            "which", "is", "are", "was", "were", "be", "been", "being", "have", "has", "had",
            "do", "does", "did", "but", "yet", "so", "because", "although", "while", "where",
            "when", "who", "whom", "whose", "its", "their", "our", "my", "your"
        }

        all_sentences = []
        for src in context_sources:
            raw = src.get("snippet", "").strip()
            # Clean OCR artifacts and unprintable chars while preserving newlines
            raw = re.sub(r'[\x00-\x09\x0b-\x1f\x7f-\x9f\ufffd]', ' ', raw)
            raw = raw.replace('h andle', 'handle').replace('current -limiting', 'current-limiting').replace('row column', 'row-column')

            # Filter boilerplate header/footer lines
            boilerplate_pattern = re.compile(
                r'signature of|department of|college of|examination|hall ticket|autonomous|\(2[0-9]{8}\)|'
                r'batch no|project associates|prof\.|professor|hod|dept of|rgmcet|author:|===|---',
                re.I
            )

            lines = []
            title_ctx = re.sub(r'^FAQ:\s*', '', src.get("title", "") or "", flags=re.I).strip()
            faq_q_context = title_ctx if src.get("source_type") == "faq" or (src.get("title") or "").startswith("FAQ:") else ""
            for line in raw.splitlines():
                l = line.strip()
                if not l or len(l) < 3:
                    continue
                if l.startswith(("[Source:", "[Document:")):
                    continue
                q_match = re.match(r'^\*{0,2}Q:\s*(.+?)\*{0,2}$', l, flags=re.I)
                if q_match:
                    faq_q_context = q_match.group(1).strip()
                    continue
                a_match = re.match(r'^\*{0,2}A:\s*(.+?)\*{0,2}$', l, flags=re.I)
                if a_match:
                    l = a_match.group(1).strip()
                # Strip metadata prefixes
                l = re.sub(r'^(abstract:|project title:|title:)\s*', '', l, flags=re.I).strip()
                if not l:
                    continue
                if boilerplate_pattern.search(l):
                    continue
                lines.append(l)

            cleaned_text = " ".join(lines)
            cleaned_text = re.sub(r'\s+([,.:;!?])', r'\1', cleaned_text)
            cleaned_text = re.sub(r'\s{2,}', ' ', cleaned_text)

            # Split into sentences
            s_list = re.split(r'(?<=[.!?])\s+', cleaned_text)
            for s in s_list:
                s_clean = s.strip()
                if not s_clean or len(s_clean.split()) < 5:
                    continue
                # Must start with a capital letter
                if not s_clean[0].isupper():
                    continue
                # Cannot start with broken word suffixes
                if re.match(r'^(ing|tion|ed|ly|ment)\b', s_clean, re.I):
                    continue
                # Check trailing word to eliminate cutoff fragments
                last_word = re.sub(r'[^a-zA-Z]', '', s_clean.split()[-1]).lower()
                if last_word in INCOMPLETE_ENDINGS:
                    continue

                if not s_clean.endswith(('.', '!', '?')):
                    s_clean += '.'
                all_sentences.append((s_clean, faq_q_context.lower()))

        is_fallback = False
        if not all_sentences:
            content = fallback_message
            is_fallback = True
        else:
            # Score sentences by keyword relevance (include associated FAQ question context if any)
            scored_sentences = []
            seen = set()
            for s, q_ctx in all_sentences:
                s_lower = s.lower()
                if s_lower in seen:
                    continue
                seen.add(s_lower)
                combined_lower = f"{q_ctx} {s_lower}" if q_ctx else s_lower
                kw_matches = sum(1 for w in q_words if w in combined_lower)
                scored_sentences.append((kw_matches, s))

            scored_sentences.sort(key=lambda x: x[0], reverse=True)
            top_sentences = [s for sc, s in scored_sentences if sc > 0][:3]
            if not top_sentences:
                content = fallback_message
                is_fallback = True
            else:
                # Ensure every sentence ends cleanly with proper punctuation
                formatted_sentences = []
                for s in top_sentences:
                    s_trimmed = s.rstrip(',;:- ')
                    if not s_trimmed.endswith(('.', '!', '?')):
                        s_trimmed += '.'
                    formatted_sentences.append(s_trimmed)

                if len(formatted_sentences) == 1:
                    content = formatted_sentences[0]
                else:
                    intro = formatted_sentences[0]
                    bullets = "\n".join(f"• {s}" for s in formatted_sentences[1:])
                    content = f"{intro}\n\n**Key Details:**\n{bullets}"

        if is_fallback and escalation_contact and escalation_contact not in content:
            content += f"\n\n**Customer Support:**\nFeel free to email our support team at: {escalation_contact}."

        latency = int((time.time() - start_time) * 1000)
        return AIResponse(
            content=content,
            input_tokens=len(user_message.split()) * 2 + 150,
            output_tokens=len(content.split()) * 2,
            model="agentforge-local-grounded",
            latency_ms=latency,
            estimated_cost=0.0
        )
