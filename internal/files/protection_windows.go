package files

import (
	"errors"
	"runtime"
	"unsafe"

	"golang.org/x/sys/windows"
)

// DPAPI binds the resume file to this Windows user. DOCX files remain ordinary
// documents so they can be shared and opened in Word.
func protect(src []byte, encrypt bool) ([]byte, error) {
	if len(src) == 0 {
		return nil, errors.New("Missing recovery data.")
	}
	in := windows.DataBlob{Size: uint32(len(src)), Data: &src[0]}
	var out windows.DataBlob
	var err error
	if encrypt {
		err = windows.CryptProtectData(&in, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out)
	} else {
		err = windows.CryptUnprotectData(&in, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out)
	}
	runtime.KeepAlive(src)
	if err != nil {
		return nil, err
	}
	defer windows.LocalFree(windows.Handle(uintptr(unsafe.Pointer(out.Data))))
	return append([]byte(nil), unsafe.Slice(out.Data, int(out.Size))...), nil
}
func Seal(src []byte) ([]byte, error) { return protect(src, true) }
func Open(src []byte) ([]byte, error) { return protect(src, false) }
