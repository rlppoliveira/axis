"""Local execution policy shared by AXIS services."""

import json
import re
import secrets
from dataclasses import dataclass, replace
from datetime import datetime, timedelta, timezone
from time import monotonic


OLLAMA_CHAT = "http://127.0.0.1:11434/api/chat"
OLLAMA_TAGS = "http://127.0.0.1:11434/api/tags"
DIRECT = {"http": "", "https": "", "all": ""}
OUTPUT_TOKENS = 2200
MAX_CONTEXT = 65536
TASK_TIMEOUT = 90


def initialize(db):
    db.execute("""
        CREATE TABLE IF NOT EXISTS ai_executions (
            id INTEGER PRIMARY KEY, task_id TEXT NOT NULL, task TEXT NOT NULL,
            method TEXT NOT NULL, model TEXT NOT NULL, reason TEXT NOT NULL,
            attempt INTEGER NOT NULL, duration_ms INTEGER NOT NULL,
            input_estimate INTEGER, input_tokens INTEGER, output_tokens INTEGER,
            status TEXT NOT NULL, created_at TEXT NOT NULL
        )
    """)


@dataclass(frozen=True)
class Model:
    name: str
    context: int = MAX_CONTEXT
    tier: str = "standard"
    digest: str = ""


class RoutingError(RuntimeError):
    pass


def cached_response(get_db, key, hours):
    if not hours:
        return None
    db = get_db()
    try:
        row = db.execute(
            "SELECT response,created_at FROM intelligence_cache WHERE cache_key=?",
            (key,),
        ).fetchone()
    finally:
        db.close()
    if row and datetime.fromisoformat(row["created_at"]) > (
        datetime.now(timezone.utc) - timedelta(hours=hours)
    ):
        return json.loads(row["response"])
    return None


def store_response(db, key, response, hours):
    now = datetime.now(timezone.utc)
    db.execute(
        "DELETE FROM intelligence_cache WHERE created_at < ?",
        ((now - timedelta(hours=hours)).isoformat(),),
    )
    db.execute(
        "INSERT INTO intelligence_cache VALUES(?,?,?) ON CONFLICT(cache_key) DO UPDATE SET response=excluded.response,created_at=excluded.created_at",
        (key, json.dumps(response), now.isoformat()),
    )


class Router:
    def __init__(self, get_db, transport, environ):
        self.get_db = get_db
        self.transport = transport
        self.environ = environ

    def policy(self, preferred):
        try:
            registry = json.loads(self.environ.get("AXIS_LOCAL_MODELS", "{}"))
            retries = int(self.environ.get("AXIS_AI_MAX_RETRIES", "0"))
            if (
                not isinstance(registry, dict)
                or len(registry) > 16
                or not 0 <= retries <= 2
            ):
                raise ValueError
            models = {}
            for name, spec in registry.items():
                if (
                    not re.fullmatch(r"[\w./:-]{1,100}", name)
                    or not isinstance(spec, dict)
                    or type(spec.get("context")) is not int
                    or not 4096 <= spec["context"] <= MAX_CONTEXT
                    or spec.get("tier") not in ("standard", "advanced")
                ):
                    raise ValueError
                models[name] = Model(name, spec["context"], spec["tier"])
        except (TypeError, ValueError) as error:
            raise RoutingError(
                "Invalid AXIS local model registry or retry limit."
            ) from error
        if preferred != "auto":
            if registry and preferred not in models:
                raise RoutingError("Select Auto or a model in the AXIS local registry.")
            preferred_model = models.get(preferred, Model(preferred))
            models = {preferred: preferred_model}
        if not models:
            default = self.environ.get("LOCAL_DOCUMENTATION_MODEL", "qwen3:4b")
            models = {default: Model(default)}
        return list(models.values()), retries

    def installed(self, timeout=4):
        response = self.transport.get(
            OLLAMA_TAGS, timeout=timeout, allow_redirects=False, proxies=DIRECT
        )
        response.raise_for_status()
        if response.status_code != 200:
            raise ValueError("Unexpected Ollama catalog response")
        entries = response.json()["models"]
        return {
            entry["name"]: entry["digest"]
            for entry in entries
            if isinstance(entry, dict)
            and "completion" in (entry.get("capabilities") or [])
            and not entry.get("remote_host")
            and not entry.get("remote_model")
            and isinstance(entry.get("name"), str)
            and isinstance(entry.get("digest"), str)
            and entry["digest"]
        }

    def record(
        self,
        task_id,
        task,
        method,
        model,
        reason,
        attempt,
        start,
        status,
        estimate=None,
        metrics=None,
    ):
        metrics = metrics or {}
        db = self.get_db()
        try:
            db.execute(
                """INSERT INTO ai_executions
                (task_id,task,method,model,reason,attempt,duration_ms,input_estimate,
                 input_tokens,output_tokens,status,created_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    task_id,
                    task,
                    method,
                    model,
                    reason,
                    attempt,
                    round((monotonic() - start) * 1000),
                    estimate,
                    self.token_count(metrics.get("prompt_eval_count")),
                    self.token_count(metrics.get("eval_count")),
                    status,
                    datetime.now(timezone.utc).isoformat(),
                ),
            )
            db.execute(
                "DELETE FROM ai_executions WHERE id <= (SELECT MAX(id)-1000 FROM ai_executions)"
            )
            db.commit()
        finally:
            db.close()

    @staticmethod
    def token_count(value):
        return value if type(value) is int and value >= 0 else None

    def deterministic(self, task, operation):
        start = monotonic()
        task_id = secrets.token_hex(16)
        status = "failed"
        try:
            result = operation()
            status = "completed"
            return result
        finally:
            self.record(task_id, task, "python", "", "deterministic", 0, start, status)

    def structured(
        self,
        task,
        provider,
        preferred,
        schema,
        messages,
        validate,
        cached,
        *,
        advanced=False,
        output_tokens=OUTPUT_TOKENS,
        deadline=None,
    ):
        if provider != "ollama-local":
            raise RoutingError("This provider is not authorized in Local Only mode.")
        try:
            task_timeout = int(
                self.environ.get("AXIS_AI_TASK_SECONDS", str(TASK_TIMEOUT))
            )
            if not 1 <= task_timeout <= 300:
                raise ValueError
        except ValueError as error:
            raise RoutingError("Invalid local AI task time limit.") from error
        models, retries = self.policy(preferred)
        models.sort(
            key=lambda model: model.tier != ("advanced" if advanced else "standard")
        )
        # UTF-8 bytes plus protocol overhead provide a conservative input estimate.
        estimate = 256 + len(json.dumps(messages, ensure_ascii=False).encode("utf-8"))
        candidates = [
            model for model in models if estimate + output_tokens <= model.context
        ]
        task_id = secrets.token_hex(16)
        started = monotonic()
        cutoff = started + task_timeout
        if deadline is not None:
            cutoff = min(deadline, cutoff)
        if cutoff <= started:
            self.record(
                task_id,
                task,
                "local",
                "",
                "workflow_budget",
                0,
                started,
                "rejected",
                estimate,
            )
            raise RoutingError("The documentation workflow reached its AI time limit.")
        if not candidates:
            self.record(
                task_id,
                task,
                "local",
                "",
                "context_budget",
                0,
                started,
                "rejected",
                estimate,
            )
            raise RoutingError(
                "The selected context exceeds the local model budget. Select fewer sources."
            )
        try:
            installed = (
                self.installed()
                if cutoff - started >= 4
                else self.installed(timeout=cutoff - started)
            )
        except (
            self.transport.RequestException,
            ValueError,
            TypeError,
            KeyError,
        ) as error:
            self.record(
                task_id, task, "local", "", "catalog", 0, started, "unavailable"
            )
            raise RoutingError(
                "Cannot verify the local Ollama model catalog."
            ) from error
        candidates = [
            replace(model, digest=installed[model.name])
            for model in candidates
            if model.name in installed
        ]
        if not candidates:
            self.record(
                task_id, task, "local", "", "catalog", 0, started, "unavailable"
            )
            raise RoutingError("No eligible local Ollama model is installed.")
        reason = "complex_task" if advanced else "standard_task"
        if preferred != "auto":
            reason = "model_override"
        for model in candidates:
            if monotonic() >= cutoff:
                self.record(
                    task_id,
                    task,
                    "local",
                    "",
                    "time_budget",
                    0,
                    started,
                    "rejected",
                    estimate,
                )
                raise RoutingError("The local AI execution reached its time limit.")
            result = cached(model)
            if result is not None:
                try:
                    validate(result)
                except (ValueError, TypeError, KeyError):
                    continue
                self.record(
                    task_id,
                    task,
                    "cache",
                    model.name,
                    reason,
                    0,
                    started,
                    "validated",
                    estimate,
                )
                return result, model, True

        failure = (
            "The local model returned an invalid proposal or unsupported evidence."
        )
        for attempt in range(retries + 1):
            start = monotonic()
            remaining = cutoff - start
            if remaining <= 0:
                failure = "The local AI execution reached its time limit."
                break
            model = candidates[min(attempt, len(candidates) - 1)]
            attempt_reason = (
                reason
                if not attempt
                else ("local_fallback" if attempt < len(candidates) else "retry")
            )
            metrics = {}
            try:
                response = self.transport.post(
                    OLLAMA_CHAT,
                    json={
                        "model": model.name,
                        "stream": False,
                        "think": False,
                        "format": schema,
                        "messages": messages,
                        "options": {
                            "temperature": 0.1,
                            "num_predict": output_tokens,
                            "num_ctx": max(4096, estimate + output_tokens),
                        },
                    },
                    timeout=remaining,
                    allow_redirects=False,
                    proxies=DIRECT,
                )
                response.raise_for_status()
                if type(response.status_code) is int and response.status_code != 200:
                    raise self.transport.HTTPError()
                generated = response.json()
                if not isinstance(generated, dict):
                    raise ValueError("Invalid response")
                metrics = generated
                if generated.get("done_reason") == "length":
                    raise ValueError("Truncated response")
                result = json.loads(generated["message"]["content"])
                validate(result)
                status = "validated"
            except self.transport.Timeout:
                status = "timeout"
                failure = "Ollama reached the execution time limit."
            except self.transport.ConnectionError:
                status = "unavailable"
                failure = "Cannot connect to Ollama at 127.0.0.1:11434."
            except self.transport.RequestException:
                status = "provider_error"
                failure = f"Ollama rejected the request. Check whether {model.name} is available."
            except (ValueError, TypeError, KeyError):
                status = "invalid_output"
                failure = "The local model returned an invalid proposal or unsupported evidence."
            self.record(
                task_id,
                task,
                "local",
                model.name,
                attempt_reason,
                attempt + 1,
                start,
                status,
                estimate,
                metrics,
            )
            if status == "validated":
                return result, model, False
        raise RoutingError(failure)
