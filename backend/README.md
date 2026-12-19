# Python dev backend removed

The old FastAPI dev backend accepted a fixed login code and trusted an
unsigned `user_id` cookie. It is removed. The root Express server
(`server.ts`) is the only backend. Sample data loads only with
`KOTO_CENTRAL_SEED=1`.
