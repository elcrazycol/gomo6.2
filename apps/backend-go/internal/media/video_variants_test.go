package media

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/color"
	"image/jpeg"
	"testing"
	"time"
)

func TestVideoVariantsIsAnimated(t *testing.T) {
	cases := []struct {
		name string
		v    VideoVariants
		want bool
	}{
		{"soundless short", VideoVariants{Duration: 3 * time.Second}, true},
		{"soundless at the cap", VideoVariants{Duration: maxAnimatedDuration}, true},
		{"soundless long", VideoVariants{Duration: maxAnimatedDuration + time.Second}, false},
		{"has audio", VideoVariants{HasAudio: true, Duration: 3 * time.Second}, false},
		{"unknown duration", VideoVariants{}, false},
		{"converted gif is always animated", VideoVariants{FromGif: true, HasAudio: true, Duration: time.Hour}, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := tc.v.IsAnimated(); got != tc.want {
				t.Fatalf("IsAnimated = %v, want %v", got, tc.want)
			}
		})
	}

	var nilVariants *VideoVariants
	if nilVariants.IsAnimated() {
		t.Fatal("nil VideoVariants must not be animated")
	}
}

func TestCanStreamCopy(t *testing.T) {
	cases := []struct {
		name  string
		video streamInfo
		audio streamInfo
		want  bool
	}{
		{"compact h264 + aac", streamInfo{CodecName: "h264", Width: 1280, Height: 720, BitRate: "2000000"}, streamInfo{CodecName: "aac"}, true},
		{"no audio track", streamInfo{CodecName: "h264", Width: 854, Height: 480, BitRate: "1500000"}, streamInfo{}, true},
		{"mp3 audio", streamInfo{CodecName: "h264", Width: 640, Height: 360, BitRate: "1000000"}, streamInfo{CodecName: "mp3"}, true},
		{"hevc must transcode", streamInfo{CodecName: "hevc", Width: 1280, Height: 720, BitRate: "2000000"}, streamInfo{CodecName: "aac"}, false},
		{"too wide", streamInfo{CodecName: "h264", Width: 1920, Height: 1080, BitRate: "2000000"}, streamInfo{CodecName: "aac"}, false},
		{"too tall", streamInfo{CodecName: "h264", Width: 720, Height: 1280, BitRate: "2000000"}, streamInfo{CodecName: "aac"}, false},
		{"fat bitrate must transcode", streamInfo{CodecName: "h264", Width: 1280, Height: 720, BitRate: "6000000"}, streamInfo{CodecName: "aac"}, false},
		{"unknown bitrate must transcode", streamInfo{CodecName: "h264", Width: 1280, Height: 720, BitRate: "N/A"}, streamInfo{CodecName: "aac"}, false},
		{"odd dimensions must transcode", streamInfo{CodecName: "h264", Width: 719, Height: 480, BitRate: "1000000"}, streamInfo{CodecName: "aac"}, false},
		{"exotic audio must transcode", streamInfo{CodecName: "h264", Width: 1280, Height: 720, BitRate: "2000000"}, streamInfo{CodecName: "ac3"}, false},
		{"no video stream", streamInfo{}, streamInfo{CodecName: "aac"}, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := canStreamCopy(tc.video, tc.audio); got != tc.want {
				t.Fatalf("canStreamCopy = %v, want %v", got, tc.want)
			}
		})
	}
}

// TestThumbHashOfJPEG guards the poster placeholder: a clip's grid tile paints
// the same instant colour blur a photo does instead of a flat grey box.
func TestThumbHashOfJPEG(t *testing.T) {
	var buf bytes.Buffer
	source := image.NewRGBA(image.Rect(0, 0, 96, 64))
	for y := 0; y < 64; y++ {
		for x := 0; x < 96; x++ {
			source.Set(x, y, color.RGBA{R: uint8(x * 2), G: uint8(y * 3), B: 90, A: 255})
		}
	}
	if err := jpeg.Encode(&buf, source, &jpeg.Options{Quality: 80}); err != nil {
		t.Fatalf("encode poster: %v", err)
	}

	hash := thumbHashOfJPEG(buf.Bytes())
	if hash == "" {
		t.Fatal("poster produced no ThumbHash")
	}
	raw, err := base64.StdEncoding.DecodeString(hash)
	if err != nil {
		t.Fatalf("ThumbHash is not base64: %v", err)
	}
	if len(raw) == 0 || len(raw) > 64 {
		t.Fatalf("ThumbHash should be a tiny payload, got %d bytes", len(raw))
	}
	if thumbHashOfJPEG([]byte("not a jpeg")) != "" {
		t.Fatal("garbage bytes must yield no ThumbHash")
	}
}
