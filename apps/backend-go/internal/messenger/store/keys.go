package store

// DeviceKey is a published public identity key of one device.
type DeviceKey struct {
	UserID    string
	DeviceID  string
	PublicKey string
	Alg       string
	UpdatedAt string
}

// PutDeviceKey upserts a device public key and returns the updated_at string.
func PutDeviceKey(db Executor, userID, deviceID, publicKey, alg string) (string, error) {
	var updatedAt string
	err := db.QueryRow(`
		INSERT INTO messenger_device_keys (user_id, device_id, public_key, alg, updated_at)
		VALUES ($1, $2, $3, $4, NOW())
		ON CONFLICT (user_id, device_id)
		DO UPDATE SET public_key = EXCLUDED.public_key, alg = EXCLUDED.alg, updated_at = NOW()
		RETURNING updated_at
	`, userID, deviceID, publicKey, alg).Scan(&updatedAt)
	return updatedAt, err
}

// ListDeviceKeys reads a user's public device keys, newest update first.
func ListDeviceKeys(db Executor, userID string) ([]DeviceKey, error) {
	rows, err := db.Query(`
		SELECT user_id, device_id, public_key, alg, updated_at
		FROM messenger_device_keys
		WHERE user_id = $1
		ORDER BY updated_at DESC
	`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	keys := []DeviceKey{}
	for rows.Next() {
		var k DeviceKey
		if err := rows.Scan(&k.UserID, &k.DeviceID, &k.PublicKey, &k.Alg, &k.UpdatedAt); err != nil {
			return nil, err
		}
		keys = append(keys, k)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return keys, nil
}

// DeleteDeviceKey removes one device key owned by userID and returns the
// number of affected rows.
func DeleteDeviceKey(db Executor, userID, deviceID string) (int64, error) {
	result, err := db.Exec(
		`DELETE FROM messenger_device_keys WHERE user_id = $1 AND device_id = $2`,
		userID, deviceID,
	)
	if err != nil {
		return 0, err
	}
	return result.RowsAffected()
}

// GetWrappedNotesKey reads the caller's client-encrypted wrapped notes key.
// Returns sql.ErrNoRows when no backup exists.
func GetWrappedNotesKey(db Executor, userID string) (payload, updatedAt string, err error) {
	err = db.QueryRow(`
		SELECT payload, updated_at
		FROM messenger_notes_keys
		WHERE user_id = $1
	`, userID).Scan(&payload, &updatedAt)
	return payload, updatedAt, err
}

// PutWrappedNotesKey upserts the caller's wrapped notes key and returns the
// updated_at string.
func PutWrappedNotesKey(db Executor, userID, payload string) (string, error) {
	var updatedAt string
	err := db.QueryRow(`
		INSERT INTO messenger_notes_keys (user_id, payload, updated_at)
		VALUES ($1, $2, NOW())
		ON CONFLICT (user_id)
		DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()
		RETURNING updated_at
	`, userID, payload).Scan(&updatedAt)
	return updatedAt, err
}
