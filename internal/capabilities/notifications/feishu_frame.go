package notifications

import (
	"encoding/binary"
	"errors"
	"strconv"
	"time"
)

type frame struct {
	seq, log, service, method uint64
	headers                   map[string]string
	encoding, kind            string
	payload                   []byte
	logNew                    string
}

func appendBytes(dst []byte, field byte, value []byte) []byte {
	dst = binary.AppendUvarint(append(dst, field<<3|2), uint64(len(value)))
	return append(dst, value...)
}

func (f frame) marshal() []byte {
	var dst []byte
	for i, v := range []uint64{f.seq, f.log, f.service, f.method} {
		dst = binary.AppendUvarint(append(dst, byte(i+1)<<3), v)
	}
	for k, v := range f.headers {
		h := appendBytes(nil, 1, []byte(k))
		dst = appendBytes(dst, 5, appendBytes(h, 2, []byte(v)))
	}
	for i, v := range [][]byte{[]byte(f.encoding), []byte(f.kind), f.payload, []byte(f.logNew)} {
		if len(v) > 0 {
			dst = appendBytes(dst, byte(i+6), v)
		}
	}
	return dst
}

var badFrame = errors.New("invalid Feishu frame")

func readField(src *[]byte) (uint64, uint64, []byte, error) {
	tag, n := binary.Uvarint(*src)
	if n <= 0 || tag < 8 {
		return 0, 0, nil, badFrame
	}
	data := (*src)[n:]
	v, n := binary.Uvarint(data)
	if n <= 0 {
		return 0, 0, nil, badFrame
	}
	data = data[n:]
	switch tag & 7 {
	case 0:
		*src = data
		return tag >> 3, v, nil, nil
	case 2:
		if v <= uint64(len(data)) {
			*src = data[v:]
			return tag >> 3, 0, data[:v], nil
		}
	}
	return 0, 0, nil, badFrame
}

func parseFrame(src []byte) (frame, error) {
	f := frame{headers: map[string]string{}}
	for len(src) > 0 {
		field, v, data, err := readField(&src)
		if err != nil {
			return f, err
		}
		switch field {
		case 1:
			f.seq = v
		case 2:
			f.log = v
		case 3:
			f.service = v
		case 4:
			f.method = v
		case 5:
			var key, value string
			for len(data) > 0 {
				i, _, b, e := readField(&data)
				if e != nil {
					return f, e
				}
				if i == 1 {
					key = string(b)
				} else if i == 2 {
					value = string(b)
				}
			}
			f.headers[key] = value
		case 6:
			f.encoding = string(data)
		case 7:
			f.kind = string(data)
		case 8:
			f.payload = data
		case 9:
			f.logNew = string(data)
		}
	}
	return f, nil
}

type fragments struct {
	parts       [][]byte
	expires     time.Time
	size, count int
}
type assembler map[string]*fragments

func (a assembler) join(f frame, now time.Time) []byte {
	if len(f.payload) > 1<<20 {
		return nil
	}
	sum := f.headers["sum"]
	if sum == "" || sum == "1" {
		return f.payload
	}
	id := f.headers["message_id"]
	n, err := strconv.Atoi(sum)
	if err != nil || n < 2 || n > 64 || id == "" {
		return nil
	}
	i, err := strconv.Atoi(f.headers["seq"])
	if err != nil || i < 0 || i >= n {
		return nil
	}
	for k, x := range a {
		if !now.Before(x.expires) {
			delete(a, k)
		}
	}
	x := a[id]
	if x == nil {
		if len(a) >= 64 {
			return nil
		}
		x = &fragments{parts: make([][]byte, n), expires: now.Add(5 * time.Second)}
		a[id] = x
	}
	if len(x.parts) != n || x.parts[i] != nil {
		return nil
	}
	x.size += len(f.payload)
	if x.size > 1<<20 {
		delete(a, id)
		return nil
	}
	x.parts[i] = append([]byte{}, f.payload...)
	x.count++
	if x.count < n {
		return nil
	}
	delete(a, id)
	out := make([]byte, 0, x.size)
	for _, part := range x.parts {
		out = append(out, part...)
	}
	return out
}
