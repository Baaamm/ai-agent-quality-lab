{{/* Name of the pods that run the bot: the workers in queue mode, else the API itself. */}}
{{- define "travelbot.botName" -}}
{{- if .Values.queue.enabled }}travelbot-worker{{ else }}travelbot{{ end -}}
{{- end }}

{{/* Settings of a process that runs the bot (database, model, tracing). */}}
{{- define "travelbot.botEnv" -}}
- name: DATABASE_URL
  valueFrom: { secretKeyRef: { name: {{ .Values.database.secretName }}, key: url } }
{{- if or (eq .Values.llm.provider "groq") .Values.gateway.enabled }}
- { name: TRAVELBOT_PROVIDER, value: groq }
- name: GROQ_API_KEY
  valueFrom: { secretKeyRef: { name: {{ .Values.llm.secretName }}, key: apiKey } }
{{- end }}
{{- if .Values.gateway.enabled }}
# The bot speaks the Groq (OpenAI compatible) protocol, so the gateway takes the place of Groq.
# The key is then a virtual key of the gateway, not the Groq key.
- { name: GROQ_BASE_URL, value: "http://litellm.{{ .Values.gateway.namespace }}.svc:4000/v1" }
- { name: GROQ_MODEL, value: {{ .Values.gateway.primary.name | quote }} }
{{- end }}
{{- if .Values.langfuse.baseUrl }}
- { name: LANGFUSE_BASE_URL, value: {{ .Values.langfuse.baseUrl | quote }} }
- name: LANGFUSE_PUBLIC_KEY
  valueFrom: { secretKeyRef: { name: {{ .Values.langfuse.secretName }}, key: publicKey } }
- name: LANGFUSE_SECRET_KEY
  valueFrom: { secretKeyRef: { name: {{ .Values.langfuse.secretName }}, key: secretKey } }
{{- end }}
{{- end }}
