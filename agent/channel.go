package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"strings"
	"time"

	"github.com/gorilla/websocket"
)

const maxFrame = 4096

func readFrame(c *websocket.Conn, dest any) error {
	kind, payload, err := c.ReadMessage()
	if err != nil {
		return err
	}
	decoder := json.NewDecoder(bytes.NewReader(payload))
	decoder.DisallowUnknownFields()
	if kind != websocket.TextMessage || decoder.Decode(dest) != nil || decoder.Decode(new(any)) != io.EOF {
		return errors.New("invalid agent frame")
	}
	return nil
}

func openChannel(ctx context.Context, dial *websocket.Dialer, s state, auth map[string]any, wake chan<- struct{}) *websocket.Conn {
	if !validOrigin(s.Panel) {
		return nil
	}
	c, response, err := dial.DialContext(ctx, "wss://"+strings.TrimPrefix(s.Panel, "https://")+"/api/agent/ws", nil)
	if err != nil {
		if response != nil {
			response.Body.Close()
		}
		return nil
	}
	ok := false
	defer func() {
		if !ok {
			c.Close()
		}
	}()
	closeOnStop := context.AfterFunc(ctx, func() { c.Close() })
	defer closeOnStop()
	c.SetReadLimit(maxFrame)
	c.SetReadDeadline(time.Now().Add(10 * time.Second))
	c.SetWriteDeadline(time.Now().Add(5 * time.Second))
	if c.WriteJSON(auth) != nil {
		return nil
	}
	var ready struct {
		Type   string `json:"type"`
		HostID int64  `json:"hostId"`
	}
	if readFrame(c, &ready) != nil || ready.Type != "ready" || ready.HostID != s.ID {
		return nil
	}

	// Old panels send empty pings every 20 seconds. Only shorten the
	// deadline after seeing the new cadence on this connection.
	timeout := 65 * time.Second
	c.SetReadDeadline(time.Now().Add(timeout))
	ping := c.PingHandler()
	c.SetPingHandler(func(data string) error {
		if data == "live" {
			timeout = 18 * time.Second
		}
		c.SetReadDeadline(time.Now().Add(timeout))
		if data == "heartbeat" {
			select {
			case wake <- struct{}{}:
			default:
			}
		}
		return ping(data)
	})
	ok = true
	return c
}

func reconnect(ctx context.Context, connect func(*websocket.Dialer)) {
	dial := websocket.Dialer{HandshakeTimeout: 10 * time.Second}
	delay := time.Second
	failures := 0
	for ctx.Err() == nil {
		started := time.Now()
		connect(&dial)
		if ctx.Err() != nil {
			return
		}
		if time.Since(started) >= 15*time.Second {
			delay = time.Second
			failures = 0
			log.Print("Канал WSS закрыт, восстанавливаем соединение с панелью")
		} else {
			failures++
			if failures == 3 {
				log.Print("Не удаётся удержать соединение WSS с панелью. Проверьте сеть и поддержку WebSocket на прокси")
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
		delay = min(delay*2, 5*time.Second)
	}
}
