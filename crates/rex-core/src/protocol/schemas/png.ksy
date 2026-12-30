meta:
  id: png
  endian: be
seq:
  - id: signature
    contents: [0x89, "PNG", 13, 10, 26, 10]
  - id: chunks
    type: chunk
    repeat: eos
types:
  chunk:
    seq:
      - id: length
        type: u4
      - id: chunk_type
        type: u4
      - id: data
        size: length
        type:
          switch-on: chunk_type
          cases:
            0x49484452: image_header
      - id: crc
        type: u4
  image_header:
    seq:
      - id: width
        type: u4
      - id: height
        type: u4
      - id: bit_depth
        type: u1
      - id: color_type
        type: u1
      - id: compression
        type: u1
      - id: filter
        type: u1
      - id: interlace
        type: u1
