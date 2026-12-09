#!/bin/sh
# 一个容器里起三个进程：redis、back、play。任何一个退出，整个容器退出，让 Cloudflare 重启它。
set -e
redis-server --port 6379 --bind 127.0.0.1 --save "" --appendonly no --dir /var/lib/wa-redis --daemonize no &
REDIS=$!
(cd /usr/src/back && REDIS_HOST=127.0.0.1 MAP_STORAGE_URL=127.0.0.1:50053 exec npm run runprod) &
BACK=$!
(cd /usr/src/play && REDIS_HOST=127.0.0.1 API_URL=127.0.0.1:50051 exec npm run start) &
PLAY=$!
trap 'kill $REDIS $BACK $PLAY 2>/dev/null' TERM INT
# 等任意一个先退出
while kill -0 $REDIS 2>/dev/null && kill -0 $BACK 2>/dev/null && kill -0 $PLAY 2>/dev/null; do sleep 2; done
echo "a process exited: redis=$(kill -0 $REDIS 2>/dev/null && echo up || echo down) back=$(kill -0 $BACK 2>/dev/null && echo up || echo down) play=$(kill -0 $PLAY 2>/dev/null && echo up || echo down)" >&2
kill $REDIS $BACK $PLAY 2>/dev/null || true
exit 1
