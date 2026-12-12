#!/bin/bash
/usr/local/bin/dockerd-entrypoint.sh dockerd &

# Как в server/test/docker/entrypoint.sh: без лимита неудачный dockerd оставлял узел молча недоступным
for _ in $(seq 1 60); do
  if docker info >/dev/null 2>&1; then
    echo "Dockerd is ready, starting sshd..."
    exec /usr/sbin/sshd -D
  fi
  sleep 1
done
echo "ERROR: dockerd не поднялся за 60 секунд — sshd не запущен (смотрите логи контейнера выше)" >&2
exit 1
