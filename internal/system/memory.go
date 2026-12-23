package system

import (
	"context"
	"os/exec"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"
)

type MemoryHardware struct {
	Types         []string `json:"types,omitempty"`
	ReportedSlots *int     `json:"reportedSlots,omitempty"`
	EmptySlots    *int     `json:"emptySlots,omitempty"`
	MaxCapacity   uint64   `json:"maxCapacity,omitempty"`
	Installed     uint64   `json:"installed,omitempty"`
}

func readMemoryHardware() *MemoryHardware {
	if runtime.GOOS != "linux" {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	var output []byte
	var err error
	for _, args := range [][]string{
		{"dmidecode", "--type", "16", "--type", "17"},
		{"sudo", "-n", "/usr/sbin/dmidecode", "--type", "16", "--type", "17"},
		{"sudo", "-n", "dmidecode", "--type", "16", "--type", "17"},
	} {
		output, err = exec.CommandContext(ctx, args[0], args[1:]...).Output()
		if err == nil && len(output) > 0 {
			if hw := parseMemoryHardware(string(output)); hw != nil {
				return hw
			}
		}
	}
	return nil
}

// CheckDMIAccess reports whether BIOS/SMBIOS RAM hardware info is currently readable.
func CheckDMIAccess() bool {
	return readMemoryHardware() != nil
}

type memoryDMIRecord struct {
	handle string
	kind   string
	fields map[string]string
}

func parseMemoryHardware(output string) *MemoryHardware {
	var records []memoryDMIRecord
	for line := range strings.SplitSeq(output, "\n") {
		if strings.HasPrefix(line, "Handle ") {
			header := strings.Split(line, ",")
			if len(header) < 2 {
				continue
			}
			records = append(records, memoryDMIRecord{
				handle: strings.TrimPrefix(header[0], "Handle "),
				kind:   strings.TrimSpace(header[1]),
				fields: make(map[string]string),
			})
		} else if len(records) > 0 {
			if key, value, ok := strings.Cut(strings.TrimSpace(line), ":"); ok {
				records[len(records)-1].fields[key] = strings.TrimSpace(value)
			}
		}
	}

	hardware := &MemoryHardware{}
	slots, empty := 0, 0
	allSlotsKnown, allMaxKnown := true, true
	arraysFound := false
	for _, array := range records {
		if array.kind != "DMI type 16" || array.fields["Use"] != "System Memory" {
			continue
		}
		arraysFound = true
		capacity := parseDMIMemorySize(array.fields["Maximum Capacity"])
		allMaxKnown = allMaxKnown && capacity > 0
		hardware.MaxCapacity += capacity

		expected, _ := strconv.Atoi(array.fields["Number Of Devices"])
		found := 0
		for _, device := range records {
			if device.kind != "DMI type 17" || device.fields["Array Handle"] != array.handle {
				continue
			}
			size := parseDMIMemorySize(device.fields["Size"])
			switch {
			case device.fields["Size"] == "No Module Installed":
				found++
				empty++
			case size > 0:
				found++
				hardware.Installed += size
				kind := device.fields["Type"]
				switch strings.ToLower(kind) {
				case "", "unknown", "other", "not specified":
				default:
					if !slices.Contains(hardware.Types, kind) {
						hardware.Types = append(hardware.Types, kind)
					}
				}
			}
		}
		allSlotsKnown = allSlotsKnown && expected > 0 && found == expected
		slots += found
	}
	if !arraysFound {
		return nil
	}
	if allSlotsKnown {
		hardware.ReportedSlots, hardware.EmptySlots = &slots, &empty
	} else {
		hardware.Installed = 0
	}
	if !allMaxKnown {
		hardware.MaxCapacity = 0
	}
	return hardware
}

func parseDMIMemorySize(value string) uint64 {
	fields := strings.Fields(value)
	if len(fields) != 2 {
		return 0
	}
	size, err := strconv.ParseUint(fields[0], 10, 64)
	if err != nil {
		return 0
	}
	switch fields[1] {
	case "kB", "KB":
		return size << 10
	case "MB":
		return size << 20
	case "GB":
		return size << 30
	case "TB":
		return size << 40
	default:
		return 0
	}
}
