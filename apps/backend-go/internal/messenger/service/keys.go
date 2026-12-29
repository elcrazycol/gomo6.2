// Package service holds small use-case orchestration over store/policy that
// does not depend on gin/HTTP. Handlers stay thin adapters over this layer.
package service

import (
	"fmt"
	"strings"

	"github.com/gomo6/backend/internal/messenger/store"
)

// Notes key backup contract constants.
const (
	NotesKeyMarker = "e2ekey1:"
	MaxNotesKeyLen = 8192
)

// PutDeviceKey validates and upserts a device public key.
func PutDeviceKey(db store.Executor, userID, deviceID, publicKey, alg string) (store.DeviceKey, error) {
	deviceID = strings.TrimSpace(deviceID)
	publicKey = strings.TrimSpace(publicKey)
	if deviceID == "" || publicKey == "" {
		return store.DeviceKey{}, fmt.Errorf("device_id and public_key are required")
	}
	if strings.ContainsAny(deviceID, " \t\n\r") {
		return store.DeviceKey{}, fmt.Errorf("invalid device_id")
	}
	if alg == "" {
		alg = "p256-aesgcm"
	}
	updatedAt, err := store.PutDeviceKey(db, userID, deviceID, publicKey, alg)
	if err != nil {
		return store.DeviceKey{}, err
	}
	return store.DeviceKey{UserID: userID, DeviceID: deviceID, PublicKey: publicKey, Alg: alg, UpdatedAt: updatedAt}, nil
}

// ListDeviceKeys reads a user's published device keys.
func ListDeviceKeys(db store.Executor, userID string) ([]store.DeviceKey, error) {
	return store.ListDeviceKeys(db, userID)
}

// DeleteDeviceKey removes one of the caller's device keys.
func DeleteDeviceKey(db store.Executor, userID, deviceID string) (int64, error) {
	return store.DeleteDeviceKey(db, userID, deviceID)
}

// SaveNotesKey validates and stores the wrapped notes key backup.
func SaveNotesKey(db store.Executor, userID, payload string) (string, error) {
	payload = strings.TrimSpace(payload)
	if !strings.HasPrefix(payload, NotesKeyMarker) {
		return "", fmt.Errorf("invalid encrypted notes key payload")
	}
	if len(payload) > MaxNotesKeyLen {
		return "", fmt.Errorf("notes key payload too large")
	}
	return store.PutWrappedNotesKey(db, userID, payload)
}
