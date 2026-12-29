import os
import pytest
from app.core.config import settings


def _clear_runtime_caches():
    from app.core.dependencies import _USER_COMPANY_ID_CACHE
    from app.services import agent_runtime
    from app.services.cache_service import _IN_MEMORY_CACHE, _SEMANTIC_CACHE
    from app.services.knowledge_service import _KNOWLEDGE_INDEX_CACHE, _KNOWLEDGE_CANDIDATES_CACHE

    _USER_COMPANY_ID_CACHE.clear()
    agent_runtime._CACHED_PROVIDER = None
    agent_runtime._RUNTIME_COMPANY_CACHE.clear()
    agent_runtime._RUNTIME_AGENT_CACHE.clear()
    agent_runtime._RUNTIME_TEMPLATE_CACHE.clear()
    agent_runtime._RUNTIME_USAGE_COUNT.clear()
    _IN_MEMORY_CACHE.clear()
    _SEMANTIC_CACHE.clear()
    _KNOWLEDGE_INDEX_CACHE.clear()
    _KNOWLEDGE_CANDIDATES_CACHE.clear()


@pytest.fixture(autouse=True, scope="module")
def isolate_module_caches():
    _clear_runtime_caches()
    yield
    _clear_runtime_caches()


@pytest.fixture(autouse=True, scope="session")
def isolate_test_environment():
    """
    Ensure automated tests use deterministic local fallback
    and in-memory SQLite isolation without hitting live AI provider APIs.
    """
    original_gemini = settings.GOOGLE_API_KEY
    original_openai = settings.OPENAI_API_KEY
    original_db = settings.DATABASE_URL
    original_bootstrap = settings.ADMIN_BOOTSTRAP_KEY
    original_env = {k: os.environ.get(k) for k in ("GOOGLE_API_KEY", "GEMINI_API_KEY", "OPENAI_API_KEY")}

    from app.enterprise_rag.config import enterprise_settings
    original_ent_gemini = enterprise_settings.GOOGLE_API_KEY

    settings.GOOGLE_API_KEY = None
    settings.OPENAI_API_KEY = None
    enterprise_settings.GOOGLE_API_KEY = None
    if not settings.ADMIN_BOOTSTRAP_KEY:
        settings.ADMIN_BOOTSTRAP_KEY = "test-admin-bootstrap-key"

    for k in ("GOOGLE_API_KEY", "GEMINI_API_KEY", "OPENAI_API_KEY"):
        os.environ.pop(k, None)

    _clear_runtime_caches()

    yield

    _clear_runtime_caches()
    settings.GOOGLE_API_KEY = original_gemini
    settings.OPENAI_API_KEY = original_openai
    settings.DATABASE_URL = original_db
    settings.ADMIN_BOOTSTRAP_KEY = original_bootstrap
    enterprise_settings.GOOGLE_API_KEY = original_ent_gemini
    for k, val in original_env.items():
        if val is not None:
            os.environ[k] = val
        else:
            os.environ.pop(k, None)
