package main

import (
	"embed"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"time"

	"server-dashboard/internal/api"
	"server-dashboard/internal/config"
)

//go:embed all:web/dist
var embeddedDist embed.FS

func main() {
	cfg := config.Load()

	distFS, err := fs.Sub(embeddedDist, "web/dist")
	if err != nil {
		log.Fatalf("Failed to load embedded web/dist: %v", err)
	}

	srv := api.NewServer(cfg, distFS)

	fmt.Printf("========================================================\n")
	fmt.Printf("  NexusOps Server Control Center\n")
	fmt.Printf("  Listening on : http://0.0.0.0%s\n", cfg.ListenAddr)
	fmt.Printf("  Default user : %s\n", cfg.GetUsername())
	fmt.Printf("  Projects dir : %s\n", cfg.SrcRoot)
	fmt.Printf("========================================================\n")

	httpSrv := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	if err := httpSrv.ListenAndServe(); err != nil {
		log.Fatalf("Server stopped: %v", err)
	}
}
