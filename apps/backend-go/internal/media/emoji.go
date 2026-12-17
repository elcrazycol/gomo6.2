package media

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"image"
	"image/color"
	"image/gif"
	_ "image/jpeg"
	"image/png"
	"math"

	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

const (
	// EmojiMaxDimension is the long-edge cap for custom emoji assets. It is
	// deliberately generous for a crisp 2×/3× emoji in a chat list while still
	// keeping a whole pack cheap to load.
	EmojiMaxDimension = 512

	emojiMaxSourceBytes   = 25 * 1024 * 1024
	emojiMaxSourcePixels  = 40_000_000
	emojiStaticMaxBytes   = 512 * 1024
	emojiAnimatedMaxBytes = 2 * 1024 * 1024
	emojiMaxAnimatedFrame = 300
	emojiJPEGQuality      = 90
	emojiPNGMaxBytes      = 1536 * 1024
)

// EmojiImage is a normalized custom emoji asset ready to be stored. Static
// images are downscaled to fit EmojiMaxDimension and re-encoded (opaque images
// become JPEG, transparent ones stay PNG) so an oversized phone photo never
// turns into a storage or bandwidth problem. Animated GIFs are resized frame by
// frame; animated WebPs (which have no pure-Go encoder in this build) are kept
// in place when they already fit.
type EmojiImage struct {
	Data        []byte
	Width       int
	Height      int
	IsAnimated  bool
	ContentType string
	Extension   string
}

// ProcessEmojiImage validates and normalizes an uploaded emoji image. It never
// returns an error merely because the source is large — the image is resized
// and compressed automatically. Errors are reserved for non-images, broken
// files, or pathological inputs (decompression bombs / absurd frame counts).
func ProcessEmojiImage(data []byte) (*EmojiImage, error) {
	if len(data) == 0 {
		return nil, fmt.Errorf("invalid emoji image")
	}
	if len(data) > emojiMaxSourceBytes {
		return nil, fmt.Errorf("emoji file is too large (max %dMB)", emojiMaxSourceBytes/(1024*1024))
	}

	config, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return nil, fmt.Errorf("invalid emoji image")
	}
	if config.Width <= 0 || config.Height <= 0 {
		return nil, fmt.Errorf("invalid emoji image")
	}
	if config.Width > 12000 || config.Height > 12000 || config.Width*config.Height > emojiMaxSourcePixels {
		return nil, fmt.Errorf("emoji image dimensions are too large")
	}

	// Animated WebP cannot be decoded by x/image/webp (static-only) and we have
	// no WebP encoder in the pure-Go build: preserve the container, strip its
	// metadata chunks and enforce sane bounds.
	if format == "webp" {
		if animated, w, h, ok := webpInfo(data); ok && animated {
			if w <= 0 || h <= 0 {
				w, h = config.Width, config.Height
			}
			if w > EmojiMaxDimension || h > EmojiMaxDimension {
				return nil, fmt.Errorf("animated WebP must not exceed %d×%dpx", EmojiMaxDimension, EmojiMaxDimension)
			}
			if len(data) > emojiAnimatedMaxBytes {
				return nil, fmt.Errorf("animated emoji is too large (max %dKB)", emojiAnimatedMaxBytes/1024)
			}
			return &EmojiImage{
				Data:        stripWebPMetadata(data),
				Width:       w,
				Height:      h,
				IsAnimated:  true,
				ContentType: "image/webp",
				Extension:   ".webp",
			}, nil
		}
	}

	if format == "gif" {
		anim, err := gif.DecodeAll(bytes.NewReader(data))
		if err != nil {
			return nil, fmt.Errorf("invalid emoji image")
		}
		if len(anim.Image) > 1 {
			return processAnimatedEmojiGIF(anim, config.Width, config.Height)
		}
		if len(anim.Image) == 1 {
			return processStaticEmoji(anim.Image[0])
		}
		return nil, fmt.Errorf("invalid emoji image")
	}

	// A client-compressed static WebP that already fits our bounds is kept as
	// WebP (metadata stripped) so we do not decode it just to re-encode it as a
	// larger PNG/JPEG.
	if format == "webp" && config.Width <= EmojiMaxDimension && config.Height <= EmojiMaxDimension && len(data) <= emojiStaticMaxBytes {
		return &EmojiImage{
			Data:        stripWebPMetadata(data),
			Width:       config.Width,
			Height:      config.Height,
			ContentType: "image/webp",
			Extension:   ".webp",
		}, nil
	}

	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, fmt.Errorf("invalid emoji image")
	}
	return processStaticEmoji(img)
}

func processStaticEmoji(src image.Image) (*EmojiImage, error) {
	bounds := src.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	if width <= 0 || height <= 0 {
		return nil, fmt.Errorf("invalid emoji image")
	}

	opaque := imageIsOpaque(src)
	if opaque {
		// Opaque photos become compact JPEGs. Quality steps and, as a last
		// resort, a smaller long edge keep the stored asset bounded without
		// ever bouncing a high-resolution upload back to the user.
		for _, scale := range []float64{1, 0.75, 0.5, 0.375, 0.25} {
			img := fitToDimension(src, EmojiMaxDimension, scale)
			for _, quality := range []int{emojiJPEGQuality, 82, 74, 66} {
				out, err := encodeJPEG(img, quality)
				if err != nil {
					return nil, fmt.Errorf("failed to encode emoji image")
				}
				if len(out) <= emojiStaticMaxBytes {
					w, h := img.Bounds().Dx(), img.Bounds().Dy()
					return &EmojiImage{
						Data:        out,
						Width:       w,
						Height:      h,
						ContentType: "image/jpeg",
						Extension:   ".jpg",
					}, nil
				}
			}
		}
		// Fall through to PNG if an adversarial noise image still won't fit as
		// JPEG at the smallest step.
	}

	for _, scale := range []float64{1, 0.75, 0.5, 0.375, 0.25} {
		img := fitToDimension(src, EmojiMaxDimension, scale)
		var out bytes.Buffer
		enc := png.Encoder{CompressionLevel: png.BestCompression}
		if err := enc.Encode(&out, img); err != nil {
			return nil, fmt.Errorf("failed to encode emoji image")
		}
		if out.Len() <= emojiPNGMaxBytes {
			w, h := img.Bounds().Dx(), img.Bounds().Dy()
			return &EmojiImage{
				Data:        out.Bytes(),
				Width:       w,
				Height:      h,
				ContentType: "image/png",
				Extension:   ".png",
			}, nil
		}
	}
	return nil, fmt.Errorf("emoji image is too complex to encode")
}

func processAnimatedEmojiGIF(anim *gif.GIF, width, height int) (*EmojiImage, error) {
	if len(anim.Image) > emojiMaxAnimatedFrame {
		return nil, fmt.Errorf("animation has too many frames (max %d)", emojiMaxAnimatedFrame)
	}
	if width <= 0 || height <= 0 {
		width, height = anim.Config.Width, anim.Config.Height
	}
	if width <= 0 || height <= 0 {
		b := anim.Image[0].Bounds()
		width, height = b.Dx(), b.Dy()
	}
	baseScale := math.Min(1, float64(EmojiMaxDimension)/float64(maxInt(width, height)))
	for _, factor := range []float64{1, 0.75, 0.5, 0.375, 0.25, 0.125} {
		scale := baseScale * factor
		candidate, scaledW, scaledH, err := scaleGIF(anim, width, height, scale)
		if err != nil {
			return nil, fmt.Errorf("failed to encode emoji animation")
		}
		var out bytes.Buffer
		if err := gif.EncodeAll(&out, candidate); err != nil {
			return nil, fmt.Errorf("failed to encode emoji animation")
		}
		if out.Len() <= emojiAnimatedMaxBytes {
			return &EmojiImage{
				Data:        out.Bytes(),
				Width:       scaledW,
				Height:      scaledH,
				IsAnimated:  true,
				ContentType: "image/gif",
				Extension:   ".gif",
			}, nil
		}
	}
	return nil, fmt.Errorf("animated emoji is too large (max %dKB)", emojiAnimatedMaxBytes/1024)
}

func scaleGIF(anim *gif.GIF, width, height int, scale float64) (*gif.GIF, int, int, error) {
	newW := maxInt(1, int(math.Round(float64(width)*scale)))
	newH := maxInt(1, int(math.Round(float64(height)*scale)))
	if scale == 1 {
		// Clone the metadata slices so the caller's decoded GIF isn't shared.
		out := *anim
		out.Config = image.Config{ColorModel: anim.Config.ColorModel, Width: width, Height: height}
		return &out, width, height, nil
	}

	frames := make([]*image.Paletted, 0, len(anim.Image))
	for _, frame := range anim.Image {
		if frame == nil {
			return nil, 0, 0, fmt.Errorf("empty frame")
		}
		b := frame.Bounds()
		x0 := int(math.Round(float64(b.Min.X) * scale))
		y0 := int(math.Round(float64(b.Min.Y) * scale))
		fw := maxInt(1, int(math.Round(float64(b.Dx())*scale)))
		fh := maxInt(1, int(math.Round(float64(b.Dy())*scale)))
		palette := frame.Palette
		if len(palette) == 0 {
			palette = minimalGIFPalette
		}
		dst := image.NewPaletted(image.Rect(x0, y0, x0+fw, y0+fh), palette)
		draw.CatmullRom.Scale(dst, dst.Rect, frame, b, draw.Src, nil)
		frames = append(frames, dst)
	}
	out := &gif.GIF{
		Image:           frames,
		Delay:           append([]int(nil), anim.Delay...),
		LoopCount:       anim.LoopCount,
		Disposal:        append([]byte(nil), anim.Disposal...),
		Config:          image.Config{ColorModel: anim.Config.ColorModel, Width: newW, Height: newH},
		BackgroundIndex: anim.BackgroundIndex,
	}
	return out, newW, newH, nil
}

var minimalGIFPalette = color.Palette{
	color.Transparent,
	color.Black,
	color.White,
	color.NRGBA{R: 255, G: 0, B: 0, A: 255},
	color.NRGBA{R: 0, G: 255, B: 0, A: 255},
	color.NRGBA{R: 0, G: 0, B: 255, A: 255},
	color.NRGBA{R: 255, G: 255, B: 0, A: 255},
	color.NRGBA{R: 0, G: 255, B: 255, A: 255},
	color.NRGBA{R: 255, G: 0, B: 255, A: 255},
}

// fitToDimension scales src so its long edge is at most maxDim, then applies an
// extra multiplier (used when an encoded image is still heavier than desired).
func fitToDimension(src image.Image, maxDim int, extra float64) *image.NRGBA {
	bounds := src.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	scale := math.Min(1, float64(maxDim)/float64(maxInt(width, height))) * extra
	newWidth := maxInt(1, int(math.Round(float64(width)*scale)))
	newHeight := maxInt(1, int(math.Round(float64(height)*scale)))
	if newWidth == width && newHeight == height {
		if n, ok := src.(*image.NRGBA); ok {
			return n
		}
	}
	dst := image.NewNRGBA(image.Rect(0, 0, newWidth, newHeight))
	draw.CatmullRom.Scale(dst, dst.Bounds(), src, bounds, draw.Over, nil)
	return dst
}

func imageIsOpaque(img image.Image) bool {
	if o, ok := img.(interface{ Opaque() bool }); ok {
		return o.Opaque()
	}
	b := img.Bounds()
	for y := b.Min.Y; y < b.Max.Y; y++ {
		for x := b.Min.X; x < b.Max.X; x++ {
			_, _, _, a := img.At(x, y).RGBA()
			if a != 0xffff {
				return false
			}
		}
	}
	return true
}

// webpInfo reads the VP8X canvas size and animation flag from a WebP RIFF
// container. It returns ok=false when the container cannot be parsed.
func webpInfo(data []byte) (animated bool, width, height int, ok bool) {
	if len(data) < 12 || string(data[0:4]) != "RIFF" || string(data[8:12]) != "WEBP" {
		return false, 0, 0, false
	}
	end := len(data)
	if riffSize := int(binary.LittleEndian.Uint32(data[4:8])); riffSize >= 4 && 8+riffSize <= len(data) {
		end = 8 + riffSize
	}
	ok = true
	for off := 12; off+8 <= end; {
		fourcc := string(data[off : off+4])
		size := int(binary.LittleEndian.Uint32(data[off+4 : off+8]))
		if size < 0 || off+8+size > end {
			break
		}
		payload := data[off+8 : off+8+size]
		switch fourcc {
		case "ANIM":
			animated = true
		case "VP8X":
			if len(payload) >= 10 {
				flags := payload[0]
				if flags&0x02 != 0 {
					animated = true
				}
				width = 1 + (int(payload[4]) | int(payload[5])<<8 | int(payload[6])<<16)
				height = 1 + (int(payload[7]) | int(payload[8])<<8 | int(payload[9])<<16)
			}
		}
		next := off + 8 + size + (size & 1)
		if next <= off {
			break
		}
		off = next
	}
	return animated, width, height, ok
}
