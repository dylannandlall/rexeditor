meta:
  id: tls
  endian: be
seq:
  - id: records
    type: record
    repeat: eos
types:
  record:
    seq:
      - id: content_type
        type: u1
      - id: version
        type: u2
      - id: length
        type: u2
      - id: fragment
        size: length
