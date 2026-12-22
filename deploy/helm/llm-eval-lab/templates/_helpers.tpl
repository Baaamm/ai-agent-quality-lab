{{/* Chart name, used as the app name label. */}}
{{- define "llm-eval-lab.name" -}}
{{- .Chart.Name | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/* Resource name: the release name. */}}
{{- define "llm-eval-lab.fullname" -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/* Labels that select the pods. They never change after the first install. */}}
{{- define "llm-eval-lab.selectorLabels" -}}
app.kubernetes.io/name: {{ include "llm-eval-lab.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "llm-eval-lab.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version }}
{{ include "llm-eval-lab.selectorLabels" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end -}}

{{/* Evaluation job pods must not match the Service selector, so they get their own labels. */}}
{{- define "llm-eval-lab.evalSelectorLabels" -}}
app.kubernetes.io/name: {{ include "llm-eval-lab.name" . }}-eval
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/component: eval
{{- end -}}
