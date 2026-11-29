#!/bin/bash
# Тестовая «VPS»: Docker-in-Docker с SSH. Запускает dockerd, ждёт готовности и отдаёт управление sshd.
/usr/local/bin/dockerd-entrypoint.sh dockerd &

# Без лимита ожидание было бесконечным: узел молча «не готов», а причину (dockerd не стартовал) видно только в логах
for _ in $(seq 1 60); do
  if docker info >/dev/null 2>&1; then
    echo "Dockerd is ready, starting sshd..."
    exec /usr/sbin/sshd -D
  fi
  sleep 1
done
echo "ERROR: dockerd не поднялся за 60 секунд — sshd не запущен (смотрите логи контейнера выше)" >&2
exit 1
