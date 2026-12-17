package tags

import "testing"

func TestNormalize(t *testing.T) {
	cases := map[string]string{
		"  #Мемы ":      "мемы",
		"ЁЛКА":          "елка",
		"новости   дня": "новости-дня",
		"Новости_дня":   "новости-дня",
		"HOMM3":         "homm3",
		"!!!":           "",
		"  ":            "",
		"игры!!!":       "игры",
		"Аниме/манга":   "аниме-манга",
		"очень-длинный-тег-который-обрезается-до-тридцати-двух": "очень-длинный-тег-который-обрезается",
	}
	for raw, want := range cases {
		if got := Normalize(raw); got != want {
			t.Errorf("Normalize(%q) = %q, want %q", raw, got, want)
		}
	}
	// Case / ё / spacing variants collapse to the same slug — this is what
	// makes a rejected tag block its "видоизменения" too.
	if Normalize("Мемы") != Normalize("мемы") || Normalize("Ёлка") != Normalize("елка") {
		t.Fatal("variants must normalise to one slug")
	}
}

func TestDisplay(t *testing.T) {
	if got := Display("  ## Мой   тег "); got != "Мой тег" {
		t.Fatalf("Display = %q", got)
	}
	if got := Display(""); got != "" {
		t.Fatalf("empty Display = %q", got)
	}
}

func TestCleanedDedupesAndCaps(t *testing.T) {
	items := cleaned([]string{"Мемы", "мемы", "  #мемы ", "", "!!!", "a", "b", "c", "d", "e", "f"})
	if len(items) != MaxPerThread {
		t.Fatalf("expected cap %d, got %d (%+v)", MaxPerThread, len(items), items)
	}
	if items[0].slug != "мемы" || items[0].name != "Мемы" {
		t.Fatalf("unexpected first item: %+v", items[0])
	}
}
