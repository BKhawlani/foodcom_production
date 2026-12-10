# Background worker

A worker thread claims due pending/retrying or expired processing jobs with FOR UPDATE SKIP LOCKED. It commits the processing row, attempt and fencing token before reading files or calling providers. Completion locks and verifies active token and lease, then commits extraction and job/attempt state together. Expired claims mark the old attempt expired and can create a new attempt when capacity remains.

Provider errors get a safe issue code. Unreadable and permanent configuration errors terminally fail. Retriable failures use bounded exponential delay plus jitter and respect supported Retry-After within a cap. Default concurrency is one and poll interval two seconds. A three-attempt budget is typical. Manual retry of failed work makes a new observable job.

Graceful shutdown stops new poll iterations and allows bounded in-flight work. After an abrupt restart, elapsed leases are rediscovered. Provider work might repeat when a process dies after receiving a response and before persistence. Only the valid fence can commit. PostgreSQL is the queue and durable status source. [PostgreSQL 17 locking clauses](https://www.postgresql.org/docs/17/sql-select.html#SQL-FOR-UPDATE-SHARE)
