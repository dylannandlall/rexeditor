meta:
  id: gif89a
  endian: le
  bit-endian: be
seq:
  - id: signature
    contents: GIF
  - id: version
    contents: 89a
  - id: screen_width
    type: u2
  - id: screen_height
    type: u2
  - id: has_global_color_table
    type: b1
  - id: color_resolution
    type: b3
  - id: sorted
    type: b1
  - id: global_table_size_code
    type: b3
  - id: background_color_index
    type: u1
  - id: pixel_aspect_ratio
    type: u1
  - id: global_color_table
    size: 3 * (2 << global_table_size_code)
    if: has_global_color_table
  - id: blocks
    type: block
    repeat: until
    repeat-until: _.marker == block_kind::trailer
enums:
  block_kind:
    0x21: extension
    0x2c: image
    0x3b: trailer
  extension_kind:
    0x01: plain_text
    0xf9: graphic_control
    0xfe: comment
    0xff: application
types:
  block:
    seq:
      - id: marker
        type: u1
        enum: block_kind
        valid:
          any-of: [block_kind::extension, block_kind::image, block_kind::trailer]
      - id: body
        type:
          switch-on: marker
          cases:
            block_kind::extension: extension
            block_kind::image: image
  image:
    seq:
      - id: left
        type: u2
      - id: top
        type: u2
      - id: width
        type: u2
      - id: height
        type: u2
      - id: has_local_color_table
        type: b1
      - id: interlaced
        type: b1
      - id: sorted
        type: b1
      - id: reserved
        type: b2
      - id: local_table_size_code
        type: b3
      - id: local_color_table
        size: 3 * (2 << local_table_size_code)
        if: has_local_color_table
      - id: lzw_minimum_code_size
        type: u1
      - id: image_data
        type: sub_blocks
  extension:
    seq:
      - id: label
        type: u1
        enum: extension_kind
      - id: payload
        type:
          switch-on: label
          cases:
            extension_kind::graphic_control: graphic_control
            extension_kind::application: application
            extension_kind::plain_text: plain_text
            _: sub_blocks
  graphic_control:
    seq:
      - id: block_size
        contents: [4]
      - id: reserved
        type: b3
      - id: disposal_method
        type: b3
      - id: user_input
        type: b1
      - id: transparent
        type: b1
      - id: delay_centiseconds
        type: u2
      - id: transparent_color_index
        type: u1
      - id: terminator
        contents: [0]
  application:
    seq:
      - id: block_size
        contents: [11]
      - id: identifier
        size: 8
      - id: authentication_code
        size: 3
      - id: application_data
        type: sub_blocks
  plain_text:
    seq:
      - id: block_size
        contents: [12]
      - id: grid_left
        type: u2
      - id: grid_top
        type: u2
      - id: grid_width
        type: u2
      - id: grid_height
        type: u2
      - id: cell_width
        type: u1
      - id: cell_height
        type: u1
      - id: foreground_color_index
        type: u1
      - id: background_color_index
        type: u1
      - id: text
        type: sub_blocks
  sub_blocks:
    seq:
      - id: chunks
        type: sub_block
        repeat: until
        repeat-until: _.length == 0
  sub_block:
    seq:
      - id: length
        type: u1
      - id: data
        size: length
        if: length != 0
