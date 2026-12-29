import io
import json
import urllib.error
from email.message import Message

import pytest

from writer import ChatWriter


def reply(text):
    return io.BytesIO(json.dumps({"choices": [{"message": {"content": text}}]}).encode())


def http_error(code, retry_after=None):
    headers = Message()
    if retry_after:
        headers["retry-after"] = retry_after
    return urllib.error.HTTPError("https://example.test", code, "error", headers, None)


def sender(*outcomes):
    """Returns the outcomes one after the other and remembers the requests."""
    remaining = list(outcomes)
    requests = []

    def send(request, timeout):
        requests.append(request)
        outcome = remaining.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    return send, requests


def test_sends_the_key_and_returns_the_text():
    send, requests = sender(reply("new instructions"))

    writer = ChatWriter("some-model", "https://example.test/v1", "secret", send=send)

    assert writer("improve this") == "new instructions"
    assert requests[0].full_url == "https://example.test/v1/chat/completions"
    assert requests[0].get_header("Authorization") == "Bearer secret"
    assert json.loads(requests[0].data)["messages"][0]["content"] == "improve this"


def test_waits_as_long_as_the_provider_says_on_a_rate_limit():
    waits = []
    send, _ = sender(http_error(429, "7"), reply("done"))

    writer = ChatWriter("some-model", send=send, sleep=waits.append)

    assert writer("x") == "done"
    assert waits == [7.0]


def test_gives_up_after_the_last_attempt():
    send, requests = sender(*[http_error(429) for _ in range(5)])

    writer = ChatWriter("some-model", send=send, sleep=lambda seconds: None)

    with pytest.raises(urllib.error.HTTPError):
        writer("x")
    assert len(requests) == 5


def test_does_not_retry_other_errors():
    send, requests = sender(http_error(401))

    writer = ChatWriter("some-model", send=send)

    with pytest.raises(urllib.error.HTTPError):
        writer("x")
    assert len(requests) == 1
