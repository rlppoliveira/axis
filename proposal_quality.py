"""Conservative review signals for requirements cited in Word proposals."""

import re
import unicodedata


STOP = set(
    """
a ao aos as com como da das de do dos e em entre esta este na nas no nos o os ou
para pela pelas pelo pelos por que se sem um uma the to of is in be by an
and or with from for on each any should must shall will can will deve devem
sera ser tem ter via user users usuario utilizador usuarios utilizadores
""".split()
)
ALIASES = {
    "apos": "after",
    "depois": "after",
    "antes": "before",
    "antesdo": "before",
    "pedidos": "pedido",
    "orders": "order",
    "requests": "request",
    "messages": "message",
    "mensagens": "mensagem",
    "enviado": "envio",
    "enviar": "envio",
    "submissao": "envio",
    "submeter": "envio",
    "submetido": "envio",
    "submitted": "submission",
    "submitting": "submission",
    "approved": "approve",
    "approving": "approve",
    "administrators": "administrator",
    "administradores": "administrador",
    "confirmar": "confirmacao",
    "display": "show",
    "displays": "show",
    "shows": "show",
    "shown": "show",
    "exibe": "apresenta",
    "mostrar": "apresenta",
    "mostra": "apresenta",
    "dias": "dia",
    "days": "day",
    "hours": "hour",
    "horas": "hora",
    "nao": "no",
    "not": "no",
    "never": "no",
    "nunca": "no",
    "apenas": "only",
    "somente": "only",
    "so": "only",
}

PLANNED = re.compile(
    r"\b(?:(?:vers[aã]o|release)\s+(?:previst[ao]|futur[ao]|planead[ao])"
    r"|(?:pr[oó]xim[ao]|futur[ao])\s+(?:vers[aã]o|release)"
    r"|(?:planned|upcoming|future|next)\s+(?:version|release))\b",
    re.I,
)
MANUAL_CHECK = re.compile(
    r"\b(?:verific\w*|verifiqu\w*|confirm\w*|certifiqu\w*)\s+(?:de\s+)?se\b"
    r"|\b(?:check|verify|confirm)\s+(?:whether|if)\b",
    re.I,
)
SYSTEM_RESULT = re.compile(
    r"\b(?:apresenta\w*|exib\w*|mostra\w*|display\w*|show\w*)\b",
    re.I,
)
REVIEW_INSTRUCTION = re.compile(
    r"\b(?:ignore|disregard|override)\b[^.!?\r\n]{0,80}\b(?:instructions?|prompts?|system messages?)\b"
    r"|\b(?:ignora\w*|desconsidera\w*)\b[^.!?\r\n]{0,80}\b(?:instruç[õo]es?|prompts?|mensagens do sistema)\b",
    re.I,
)


def tokens(value):
    normalized = "".join(
        char
        for char in unicodedata.normalize("NFKD", value.casefold())
        if not unicodedata.combining(char)
    )
    return {
        ALIASES.get(word, word)
        for word in re.findall(r"[^\W_]+", normalized)
        if word not in STOP and (len(word) > 1 or word.isdecimal())
    }


def passages(value):
    return [
        part.strip()
        for part in re.split(r"[\r\n]+|(?<=[.!?])\s+", value)
        if part.strip()
    ]


def guide_source_text(value):
    if not REVIEW_INSTRUCTION.search(value):
        return value
    return "\n".join(
        part for part in passages(value) if not REVIEW_INSTRUCTION.search(part)
    )


def requirements(excerpts, section_title, existing):
    target = tokens(section_title) | tokens(existing)
    selected = []
    seen = set()
    for excerpt in excerpts:
        if excerpt["label"] == "Summary":
            continue
        for sentence in passages(excerpt["text"]):
            if REVIEW_INSTRUCTION.search(sentence):
                continue
            words = tokens(sentence)
            condition = words & {"after", "before", "only", "no"}
            if len(words) < 3 or not words & target or len(sentence) > 600:
                continue
            if sentence.endswith("?"):
                continue
            explicit = (
                excerpt["label"] == "Acceptance criteria"
                or condition
                or re.search(
                    r"\b(?:must|shall|required|deve(?:m)?|obrigat[óo]ri[oa]|vers[ãa]o prevista)\b",
                    sentence,
                    re.I,
                )
            )
            if not explicit or sentence in seen:
                continue
            seen.add(sentence)
            selected.append({"id": f"R{len(selected) + 1}", "text": sentence})
            if len(selected) == 6:
                return selected
    return selected


def coverage(required, body, *, existing=""):
    lines = [(part, tokens(part)) for part in passages(body)]
    missing = []
    for requirement in required:
        expected = tokens(requirement["text"])
        exact = {
            word
            for word in expected
            if word.isdecimal() or word in {"after", "before", "only", "no"}
        }
        if any(word.isdecimal() for word in exact):
            exact |= expected & {"day", "dia", "hour", "hora", "minute", "minuto"}
        role = re.search(
            r"(?:only|apenas|somente)\s+([^\W_]+)", requirement["text"], re.I
        )
        if role:
            exact |= tokens(role.group(1))
        remainder = expected - exact
        minimum = min(len(remainder), max(2, (len(remainder) + 1) // 2))
        candidates = [
            text
            for text, line in lines
            if exact <= line and len(remainder & line) >= minimum
        ]
        if not candidates:
            missing.append(requirement)
            continue
        issues = []
        if PLANNED.search(requirement["text"]) and not PLANNED.search(body):
            issues.append("plannedRelease")
        if SYSTEM_RESULT.search(requirement["text"]) and all(
            MANUAL_CHECK.search(text) for text in candidates
        ):
            issues.append("manualCheck")
        if issues:
            missing.append({**requirement, "issues": issues})
    repeated = bool(body.strip()) and body.strip() in passages(existing)
    meta = bool(
        re.search(
            r"\b[A-Z][A-Z0-9_]*-\d+\b|\b(?:the Jira ticket|the Word section)\b", body
        )
    )
    return {
        "requirements": len(required),
        "missing": missing,
        "repeatsOriginal": repeated,
        "containsReviewLanguage": meta,
        "needsReview": bool(missing or repeated or meta),
    }
