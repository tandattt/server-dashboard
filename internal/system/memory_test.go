package system

import (
	"slices"
	"strings"
	"testing"
)

func TestParseMemoryHardware(t *testing.T) {
	const output = `Handle 0x0001, DMI type 16, 23 bytes
Physical Memory Array
	Use: System Memory
	Maximum Capacity: 32 GB
	Number Of Devices: 2
Handle 0x0002, DMI type 17, 92 bytes
Memory Device
	Array Handle: 0x0001
	Size: 8192 MB
	Type: DDR4
Handle 0x0003, DMI type 17, 92 bytes
Memory Device
	Array Handle: 0x0001
	Size: No Module Installed
	Type: DDR3
Handle 0x0004, DMI type 16, 23 bytes
Physical Memory Array
	Use: Video Memory
	Maximum Capacity: 2 GB
	Number Of Devices: 1
`
	got := parseMemoryHardware(output)
	if got == nil || !slices.Equal(got.Types, []string{"DDR4"}) ||
		got.MaxCapacity != 32<<30 || got.Installed != 8<<30 ||
		got.ReportedSlots == nil || *got.ReportedSlots != 2 ||
		got.EmptySlots == nil || *got.EmptySlots != 1 {
		t.Fatalf("unexpected hardware: %+v", got)
	}

	unknown := parseMemoryHardware(strings.Replace(output, "No Module Installed", "Unknown", 1))
	if unknown.EmptySlots != nil || unknown.Installed != 0 || unknown.MaxCapacity != 32<<30 {
		t.Fatalf("unknown slot should prevent reporting complete slot and installed totals: %+v", unknown)
	}

	full := parseMemoryHardware(strings.Replace(output, "No Module Installed", "8192 MB", 1))
	if full.EmptySlots == nil || *full.EmptySlots != 0 || full.Installed != 16<<30 {
		t.Fatalf("unexpected populated slots: %+v", full)
	}
}
