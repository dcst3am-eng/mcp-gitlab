# Граница отправки GitLab credentials

Все три метода GitLabClient (`request`, `fetchAll`, `fetchPage`) используют один destination validator. API base и независимый allowed origin обязательны; fallback на gitlab.com удалён из клиента и Compose. Проверка выполняется до чтения токена и перед каждой страницей. Несовпадающие схема/host/effective port, userinfo, query/fragment в конфигурации, protocol-relative URL и выход из API prefix отклоняются.

```text
GITLAB_BASE_URL=https://gitlab.example/api/v4
GITLAB_ALLOWED_ORIGIN=https://gitlab.example
GITLAB_ALLOW_INSECURE_HTTP=false
```

Origin pin принадлежит доверенной конфигурации оператора. Он не выводится автоматически из base URL, MR или ответа сервера. Умышленная замена обоих значений доверенным оператором меняет endpoint; это не криптографическое подтверждение владельца хоста. HTTPS по умолчанию; существующий HTTP возможен только с `GITLAB_ALLOW_INSECURE_HTTP=true` и совпадением origin. HTTP не шифрует токен, даже если origin совпадает.

Все redirect запрещены (`redirect=error`, значение caller не может его отменить). При смене корпоративного URL оператор задаёт новый проверенный base/pin вручную; клиент не следует Location и не переправляет token другому origin. Namespaced project/file пути с `%2F`, raw diff и API-пагинация поддерживаются.

Ошибки содержат только фиксированную причину и числовой HTTP status. Произвольные response body/statusText/URL и network Error.message не логируются и не возвращаются как диагностические ошибки, поскольку они могут содержать отражённый credential. Значения secret и argv с токеном не нужны для диагностики.

Миграция намеренно fail-closed: старый profile без `GITLAB_ALLOWED_ORIGIN` не запускается. Сначала подготовьте отдельный candidate profile, offline tools/list smoke и разрешённый read-only smoke, сохраните прежний profile/digest для rollback. Не меняйте active MCP автоматически.

Инцидент предыдущей диагностики считается потенциальным раскрытием. Владелец подтвердил отзыв старого токена и установку нового 02.11.2026. Это подтверждение владельца, а не повторная отправка старого токена для проверки. Новый токен никогда не используется в synthetic regression tests. Операционная защита начинает действовать только после отдельно разрешённого переключения MCP на проверенный candidate.
