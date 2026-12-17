package media

import (
	"bytes"
	"image"
	"image/color"
	"image/gif"
	"image/png"
	"testing"
)

func encodePNGForTest(t *testing.T, w, h int, transparent bool) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			a := uint8(255)
			if transparent && (x+y)%3 == 0 {
				a = 0
			}
			img.SetNRGBA(x, y, color.NRGBA{R: uint8(x % 251), G: uint8(y % 241), B: 140, A: a})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	return buf.Bytes()
}

func TestProcessEmojiImage_DownscalesOpaqueToJPEG(t *testing.T) {
	input := encodePNGForTest(t, 1200, 900, false)
	out, err := ProcessEmojiImage(input)
	if err != nil {
		t.Fatalf("ProcessEmojiImage: %v", err)
	}
	if out.IsAnimated {
		t.Fatal("static image marked animated")
	}
	if out.ContentType != "image/jpeg" || out.Extension != ".jpg" {
		t.Fatalf("opaque image should become jpeg, got %s/%s", out.ContentType, out.Extension)
	}
	if out.Width > EmojiMaxDimension || out.Height > EmojiMaxDimension {
		t.Fatalf("not downscaled: %dx%d", out.Width, out.Height)
	}
	if out.Width != 512 || out.Height != 384 {
		t.Fatalf("unexpected aspect-preserving dimensions: %dx%d", out.Width, out.Height)
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(out.Data))
	if err != nil || format != "jpeg" {
		t.Fatalf("output is not a valid jpeg: format=%q err=%v", format, err)
	}
	if cfg.Width != 512 || cfg.Height != 384 {
		t.Fatalf("stored jpeg dimensions %dx%d", cfg.Width, cfg.Height)
	}
}

func TestProcessEmojiImage_PreservesAlphaAsPNG(t *testing.T) {
	input := encodePNGForTest(t, 256, 256, true)
	out, err := ProcessEmojiImage(input)
	if err != nil {
		t.Fatalf("ProcessEmojiImage: %v", err)
	}
	if out.ContentType != "image/png" || out.Extension != ".png" {
		t.Fatalf("transparent image should stay png, got %s/%s", out.ContentType, out.Extension)
	}
	img, err := png.Decode(bytes.NewReader(out.Data))
	if err != nil {
		t.Fatalf("decode output png: %v", err)
	}
	hasTransparent := false
	for _, a := range []uint8{img.At(0, 0).(color.NRGBA).A} {
		if a == 0 {
			hasTransparent = true
		}
	}
	if !hasTransparent {
		t.Fatal("alpha channel was lost")
	}
}

func TestProcessEmojiImage_ResizesAnimatedGIF(t *testing.T) {
	palette := color.Palette{color.Transparent, color.Black, color.White, color.RGBA{R: 255, G: 0, B: 0, A: 255}}
	makeFrame := func() *image.Paletted {
		f := image.NewPaletted(image.Rect(0, 0, 800, 600), palette)
		for y := 0; y < 600; y++ {
			for x := 0; x < 800; x++ {
				f.SetColorIndex(x, y, uint8((x+y)%len(palette)))
			}
		}
		return f
	}
	anim := &gif.GIF{
		Image:  []*image.Paletted{makeFrame(), makeFrame()},
		Delay:  []int{10, 10},
		Config: image.Config{ColorModel: palette, Width: 800, Height: 600},
	}
	var buf bytes.Buffer
	if err := gif.EncodeAll(&buf, anim); err != nil {
		t.Fatalf("encode gif: %v", err)
	}
	out, err := ProcessEmojiImage(buf.Bytes())
	if err != nil {
		t.Fatalf("ProcessEmojiImage gif: %v", err)
	}
	if !out.IsAnimated || out.ContentType != "image/gif" {
		t.Fatalf("animation not preserved: animated=%v type=%s", out.IsAnimated, out.ContentType)
	}
	if out.Width > EmojiMaxDimension || out.Height > EmojiMaxDimension {
		t.Fatalf("gif not downscaled: %dx%d", out.Width, out.Height)
	}
	decoded, err := gif.DecodeAll(bytes.NewReader(out.Data))
	if err != nil {
		t.Fatalf("decode output gif: %v", err)
	}
	if len(decoded.Image) != 2 {
		t.Fatalf("expected 2 frames, got %d", len(decoded.Image))
	}
}

func TestProcessEmojiImage_RejectsInvalid(t *testing.T) {
	if _, err := ProcessEmojiImage([]byte("not an image")); err == nil {
		t.Fatal("expected error for invalid image")
	}
	if _, err := ProcessEmojiImage(nil); err == nil {
		t.Fatal("expected error for empty input")
	}
}
