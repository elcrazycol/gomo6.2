# Архитектура мессенджера (после декомпозиции)

## Backend (`apps/backend-go/internal/messenger`)

Пакет `messenger` остаётся HTTP-фасадом/оркестратором (совместимость с `routes.go`
и тестами), а независимые слои вынесены в подпакеты:

| Пакет | Ответственность |
|---|---|
| `messenger/model` | wire-DTO запросов/ответов, без HTTP/SQL/crypto |
| `messenger/policy` | доступ к диалогу (`LoadAccess`), членство, `CanSendDirect` (блоки + `dm_policy`) |
| `messenger/store` | SQL-граница (`Executor`), device keys, wrapped notes keys |
| `messenger/content` | валидация/нормализация контента, HTML-фильтр, лимиты, audio meta |
| `messenger/e2e` | замороженный 1:1 E2E-контракт за `MESSENGER_E2E_EXPERIMENTAL` |
| `internal/crypto` | keyring v3, конверты/AAD, ротация, объектное шифрование вложений |
| `messenger/service` | use-case обвязка над store/policy (device keys, notes key validation) |
| `messenger/httpapi` | тонкие HTTP-адаптеры (bind/validate/JSON) для key-directory/notes-key |
| `messenger/botwire` | bot-boundary типы/хелперы (APIError/ChatInfo/attachment objects) |
| `messenger/notify` | форматирование push-текста |
| `messenger/realtime` | типизированные payload-билдеры realtime-событий |
| `internal/database` | миграции, RLS-posture проверка, интеграционный RLS-тест |

Файлы верхнего уровня разбиты по ресурсам/операциям: `messenger_messages_{send,read,forward}.go`,
`messenger_blocks.go`, `messenger_preview.go`, `messenger_envelope.go`,
`messenger_conversation_lifecycle.go`, `messenger_bot_*.go`, `messenger_groups.go` и т.д.
Удалены package-глобалы `publishPool` (теперь `h.workers`/`h.bgGo`) и
`messengerEncryptionKey` (единый keyring в `internal/crypto`).

CLI:
- `cmd/reencrypt-messenger` — перевод сообщений/превью/вложений на активный ключ keyring;
- `cmd/messenger-retention` — чистка старых tombstones (`deleted_at`) и осиротевших объектов `uploads`.

## Frontend (`apps/web/src`)

`stores/messengerStore.ts` — тонкий фасад (~90 строк): собирает Zustand-стор из слайсов,
реэкспортирует публичный API и селекторы.

- `stores/messenger/slices/*.ts` — слайсы действий: `syncSlice`, `sendSlice`,
  `messageActionsSlice`, `conversationLifecycleSlice`, `pinsReactionsSlice`,
  `notesSlice`, `receiptsSlice`, `localSlice`.
- `stores/messenger/runtimeState.ts` — таймеры, очереди receipt/outbox, поколения
  загрузок, lifecycle-хелперы.
- `stores/messenger/notesRuntime.ts` — расшифровка notes/E2E и превью.
- `stores/messenger/messageHelpers.ts` — preview/delete-exit/outbox-хелперы.
- `stores/messenger/storeContext.ts` — связка извлечённых модулей с живым стором
  без ESM-цикла.

Компоненты:
- `components/messenger/messages/` — `MessageInlineKeyboard`, `ConfirmDeleteMessageDialog`,
  `messageListRead` (и далее сюда выносятся части `MessageList`/`MessageBubble`);
- `components/messenger/composer/composerUtils.ts` — константы/вставка файлов композера;
- `components/messenger/profile/SharedMediaTile.tsx` — плитка общего медиа;
- `components/messenger/voice/voiceRecorderUtils.ts` — константы/утилиты диктофона.

Оставшиеся крупные файлы (`MessageList.tsx`, `ChatView.tsx`, `MessageComposer.tsx`,
`MessageBubble.tsx`, `NotesSettingsDialog.tsx`) функционально работают и покрыты
тестами; их дальнейшее дробление на хуки/подкомпоненты — следующий безопасный шаг
(без изменения поведения).
