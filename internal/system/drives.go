package system

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

type DriveInfo struct {
	Name     string `json:"name"`
	Model    string `json:"model,omitempty"`
	Type     string `json:"type,omitempty"`
	Capacity uint64 `json:"capacity"`
}

func readDrives() []DriveInfo {
	const root = "/sys/block"
	entries, err := os.ReadDir(root)
	if err != nil {
		return nil
	}
	var drives []DriveInfo
	for _, entry := range entries {
		name := entry.Name()
		path := filepath.Join(root, name)
		// Ignore software-only devices such as loop, RAID and device mapper.
		if _, err := os.Stat(filepath.Join(path, "device")); err != nil {
			continue
		}
		if readBlockAttribute(path, "device/type") == "5" {
			continue // optical drive
		}
		sectors, err := strconv.ParseUint(readBlockAttribute(path, "size"), 10, 64)
		if err != nil || sectors == 0 {
			continue
		}
		drive := DriveInfo{
			Name:     name,
			Model:    readBlockAttribute(path, "device/model"),
			Capacity: sectors * 512, // sysfs reports size in 512-byte sectors
		}
		switch {
		case strings.HasPrefix(name, "nvme"):
			drive.Type = "NVMe"
		case strings.HasPrefix(name, "mmcblk"):
			drive.Type = readBlockAttribute(path, "device/type")
			if drive.Type == "MMC" {
				drive.Type = "eMMC"
			}
		default:
			switch readBlockAttribute(path, "queue/rotational") {
			case "0":
				drive.Type = "Không quay"
			case "1":
				drive.Type = "Ổ quay"
			}
		}
		drives = append(drives, drive)
	}
	return drives
}

func readBlockAttribute(devicePath, attribute string) string {
	value, err := os.ReadFile(filepath.Join(devicePath, attribute))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(value))
}
