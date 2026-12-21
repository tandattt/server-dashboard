package main

import (
	"embed"
	"fmt"
	"io/fs"
	"log"
	"net/http"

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

	if err := http.ListenAndServe(cfg.ListenAddr, srv.Handler()); err != nil {
		log.Fatalf("Server stopped: %v", err)
	}
}
