// Package store is the SQL boundary of the messenger domain. Handlers and the
// policy/service layer call these functions with the request-scoped executor
// (transaction when the messenger middleware is active, *sql.DB in direct
// tests). No gin, HTTP or realtime imports belong in this package.
package store

import "database/sql"

// Executor is the minimal SQL surface shared by *sql.Tx and *sql.DB.
type Executor interface {
	Exec(query string, args ...interface{}) (sql.Result, error)
	Query(query string, args ...interface{}) (*sql.Rows, error)
	QueryRow(query string, args ...interface{}) *sql.Row
}
