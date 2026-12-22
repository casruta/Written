package files

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
)

type Codec func([]byte) ([]byte, error)

const maxRecoveryFile = MaxDraft + (1 << 20)

type Recovery struct {
	Path       string
	Seal, Open Codec
}

func (r Recovery) Save(target *Target, draft string) error {
	return r.SaveWithSource(target, nil, draft)
}

func (r Recovery) SaveWithSource(target, source *Target, draft string) error {
	if len(draft) > MaxDraft || !json.Valid([]byte(draft)) {
		return errors.New("Cannot store the recovery draft. Save a Word file before closing.")
	}
	// This JSON is never embedded in HTML. Escaping every angle bracket and
	// ampersand could make a valid draft larger than the recovery reader allows.
	var data bytes.Buffer
	encoder := json.NewEncoder(&data)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(Session{Target: target, Source: source, Draft: json.RawMessage(draft)}); err != nil {
		return err
	}
	protected, err := r.Seal(data.Bytes())
	if err != nil {
		return err
	}
	if len(protected) == 0 || len(protected) > maxRecoveryFile {
		return errors.New("Cannot store the recovery draft. Save a Word file before closing.")
	}
	return Commit(r.Path, protected, nil)
}

func (r Recovery) Load() (Session, error) {
	var result Session
	f, err := os.Open(r.Path)
	if errors.Is(err, os.ErrNotExist) {
		return result, nil
	}
	if err != nil {
		return result, err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxRecoveryFile+1))
	if err != nil {
		return result, err
	}
	if len(data) > maxRecoveryFile {
		return result, errors.New("The recovery draft exceeds the size limit.")
	}
	clear, err := r.Open(data)
	if err != nil {
		return result, err
	}
	if err = json.Unmarshal(clear, &result); err != nil || len(result.Draft) == 0 {
		return Session{}, errors.New("The recovery draft is unreadable.")
	}
	return result, nil
}
