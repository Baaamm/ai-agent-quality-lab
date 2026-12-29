"""The model that rewrites the prompt, called through an OpenAI compatible chat API."""

import json
import time
import urllib.error
import urllib.request

GROQ_BASE_URL = "https://api.groq.com/openai/v1"
MAX_ATTEMPTS = 5
TIMEOUT_SECONDS = 120
DEFAULT_WAIT_SECONDS = 30.0
MAX_WAIT_SECONDS = 120.0
TOO_MANY_REQUESTS = 429


class ChatWriter:
    """Sends one prompt and returns the answer. Waits and tries again on a rate limit."""

    def __init__(
        self,
        model: str,
        base_url: str = GROQ_BASE_URL,
        api_key: str = "",
        send=urllib.request.urlopen,
        sleep=time.sleep,
    ) -> None:
        self._model = model
        self._url = f"{base_url.rstrip('/')}/chat/completions"
        self._api_key = api_key
        self._send = send
        self._sleep = sleep

    def __call__(self, prompt: str | list[dict]) -> str:
        request = self._request(prompt)
        for attempt in range(1, MAX_ATTEMPTS):
            try:
                return self._answer(request)
            except urllib.error.HTTPError as error:
                if error.code != TOO_MANY_REQUESTS:
                    raise
                print(f"rate limit of the writing model, waiting (attempt {attempt})")
                self._sleep(_wait_seconds(error))
        return self._answer(request)

    def _request(self, prompt: str | list[dict]) -> urllib.request.Request:
        messages = prompt if isinstance(prompt, list) else [{"role": "user", "content": prompt}]
        body = json.dumps({"model": self._model, "messages": messages}).encode()
        # Some providers refuse the default user agent of urllib.
        headers = {"Content-Type": "application/json", "User-Agent": "prompt-optimizer"}
        if self._api_key:
            headers["Authorization"] = f"Bearer {self._api_key}"
        return urllib.request.Request(self._url, data=body, headers=headers)

    def _answer(self, request: urllib.request.Request) -> str:
        with self._send(request, timeout=TIMEOUT_SECONDS) as response:
            return json.load(response)["choices"][0]["message"]["content"]


def _wait_seconds(error: urllib.error.HTTPError) -> float:
    """The provider says how long to wait. Without that, or with nonsense, a default is used."""
    try:
        seconds = float(error.headers.get("retry-after", ""))
    except ValueError:
        return DEFAULT_WAIT_SECONDS
    return min(max(seconds, 0.0), MAX_WAIT_SECONDS)
