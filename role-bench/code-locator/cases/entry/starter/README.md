# storefront-api

Customer-facing order API.

- `npm start` runs with `NODE_ENV=development`.
- `npm run start:prod` is what the production image runs.

The app's "取消订单" button historically called `POST /api/v1/orders/:id/cancel`.
