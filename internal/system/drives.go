package system

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

type DriveInfo struct {
	Name      string `json:"name"`
	Vendor    string `json:"vendor,omitempty"`
	Model     string `json:"model,omitempty"`
	Type      string `json:"type,omitempty"`
	Transport string `json:"transport,omitempty"`
	Capacity  uint64 `json:"capacity"`
}

func detectDriveTransport(devicePath, name string) string {
	if strings.HasPrefix(name, "nvme") {
		return "NVMe"
	}
	if strings.HasPrefix(name, "mmcblk") {
		return "MMC/SD"
	}
	resolved, err := filepath.EvalSymlinks(filepath.Join(devicePath, "device"))
	if err != nil {
		return ""
	}
	low := strings.ToLower(resolved)
	switch {
	case strings.Contains(low, "/usb"):
		return "USB"
	case strings.Contains(low, "/nvme"):
		return "NVMe"
	case strings.Contains(low, "/ata"):
		return "SATA"
	case strings.Contains(low, "/virtio"):
		return "VirtIO"
	default:
		return ""
	}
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
		vendor := readBlockAttribute(path, "device/vendor")
		if strings.EqualFold(vendor, "ATA") {
			vendor = ""
		}
		model := readBlockAttribute(path, "device/model")
		if vendor != "" && model != "" && !strings.HasPrefix(strings.ToLower(model), strings.ToLower(vendor)) {
			model = vendor + " " + model
		}
		drive := DriveInfo{
			Name:      name,
			Vendor:    vendor,
			Model:     model,
			Transport: detectDriveTransport(path, name),
			Capacity:  sectors * 512, // sysfs reports size in 512-byte sectors
		}
		switch {
		case strings.HasPrefix(name, "nvme"):
			drive.Type = "NVMe SSD"
		case strings.HasPrefix(name, "mmcblk"):
			drive.Type = readBlockAttribute(path, "device/type")
			if drive.Type == "MMC" {
				drive.Type = "eMMC"
			}
		default:
			switch readBlockAttribute(path, "queue/rotational") {
			case "0":
				drive.Type = "SSD (Không quay)"
			case "1":
				drive.Type = "HDD (Ổ quay)"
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
