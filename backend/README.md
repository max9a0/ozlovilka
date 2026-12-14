# Backend — подготовка

Backend пока не развёрнут. Этот каталог зарезервирован для API и worker-сервиса.

## Планируемые интерфейсы
- `GET /api/v1/status` — реальное состояние backend и worker.
- `GET /api/v1/settings` — настройки текущего Telegram-пользователя.
- `PUT /api/v1/settings` — сохранить фильтры.
- `POST /api/v1/hunt/start` — запросить запуск охоты.
- `POST /api/v1/hunt/stop` — остановить охоту.
- `GET /api/v1/events` — журнал событий.

## Важное
До появления реального адаптера Ozon Job запуск охоты должен возвращать состояние `not_configured`, а не `running`.

Telegram user ID проверяется на backend по валидированным данным Telegram Mini App. Нельзя доверять user ID, присланному клиентом без проверки подписи.

Секреты и сессии не должны попадать в frontend, логи, Git или localStorage.
