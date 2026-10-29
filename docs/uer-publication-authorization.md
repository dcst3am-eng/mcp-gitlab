# Авторизация пилотной публикации UER для MR 388!6249

Candidate MCP поддерживает `MCP_CAPABILITY_PROFILE`:

| Профиль                   | Инструменты записи                                           | Дополнительное условие                                                                       |
| ------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `reviewer` (по умолчанию) | Нет                                                          | Отдельное подключение без write credentials                                                  |
| `state_writer`            | Только `create_mr_internal_note`                             | `GITLAB_INTERNAL_NOTE_WRITE_ENABLED=true`                                                    |
| `review_publisher`        | Только `create_mr_inline_discussion`                         | `GITLAB_INLINE_DISCUSSION_WRITE_ENABLED=true`                                                |
| `discussion_writer`       | Только `create_mr_discussion_reply`, `resolve_mr_discussion` | `GITLAB_DISCUSSION_WRITE_ENABLED=true`; доверенная Hybrid Policy отдельно разрешает действия |
| `legacy`                  | Прежний набор write tools                                    | Только для совместимости, не для reviewer                                                    |

Профили ограничивают выдачу tools самим сервером для stdio и HTTP. Операторский runner дополнительно проверяет фактический `tools/list` каждого подключения. Для reviewer недопустимо оставлять второе доступное подключение с профилем `legacy` или с write credentials. Глобальная конфигурация Codex в этой задаче не менялась: включение отдельного reviewer подключения является шагом развёртывания, требующим согласования.

У установленного Codex CLI 0.164.0 есть настройки `mcp_servers.<id>.enabled_tools`, `disabled_tools` и `tools.<tool>.approval_mode` ([справочник конфигурации](https://learn.chatgpt.com/docs/config-file/config-reference)). Это дополнительная фильтрация клиента. Для запрета записи reviewer и его дочерним агентам основной барьер — отдельное MCP подключение с профилем `reviewer` и без write credentials; текстовая инструкция и режим запроса подтверждения сами по себе такого барьера не создают.

Локальный runner находится в `ai-agents-toolkit/scripts/uer_operator_publication.py`. Его запускает оператор **вне окружения reviewer**. Ему нужны три отдельные stdio-команды MCP (read, state writer, review publisher) в приватном JSON-файле, два разных 32-байтных ключа в приватных файлах и приватный каталог журнала использованных grant. Конфигурация и ключи должны принадлежать оператору и иметь права `0600`, каталог — `0700`. GitLab credentials передаются контейнерам как Docker secrets, не в аргументах команд. Агенту reviewer эти файлы и подключения не предоставляются.

Сначала оператор проверяет исходный Application Review State и неизменённый Publication Plan. Затем выполняет `issue-state` и `write-state` для точного SHA-256 исходного state. После подтверждения записи выполняет `issue` и `publish` с двумя независимыми grant для publication event и inline discussion. Команды требуют ручного ввода `APPROVE 388!6249` через TTY. Grant связывает issuer, operation, GitLab actor 83, project 388, MR 6249, review ID, digest плана, выбранные fingerprints, SHA-256 текста комментария, Git SHA, diff version и время истечения (не более 10 минут). Однократность фиксируется в приватном каталоге атомарным `O_EXCL` до первой возможной записи. При неизвестном результате POST повторная отправка с тем же grant отклоняется; дальнейшее действие требует read-only сверки и нового разрешения оператора.

`McpTrustedContext`, `IdentityPolicy`, `GitLabStateWriter` и `ControlledPublisher` проверяют свежие API-данные actor, membership, MR revision, историю state и diff position. Runner не выдаёт Risk Approver. Публикация по текущей задаче не запускалась, GitLab POST не выполнялся.

Завершение discussion выполняет существующий `scripts/uer_hybrid_operator.py`
через режимы `reply` и `resolve`, с `--finding-id`, `--reply-file` и
`--expected-state-id`. Для этих режимов приватный MCP config содержит только
`read` и `discussion_writer` вместе с `project_id`, `mr_iid`, `actor_id`. Runner
проверяет фактический набор tools и GitLab identity writer. Профиль discussion_writer
не получает state writer, publisher или approve. `--preflight` запрещает все записи,
сохраняя проверки policy, Evidence и дубликатов. Разрешения прежнего publication
grant не распространяются на reply/resolve. Подписывать новую policy можно только
на основании отдельного разрешения оператора; отсутствие policy блокирует запись.
