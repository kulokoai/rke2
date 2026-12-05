#!/bin/bash
NET=kuloko_kuloko-internal
timed() { # host label
  docker run --rm --network "$NET" -v /home/mubuntu/kuloko/compose/bench:/work --user 0:0 curlimages/curl:latest sh -c "
    t0=\$(date +%s.%N)
    curl -s -o /work/out_$2.json -F to_formats=md -F do_ocr=true -F ocr_engine=easyocr -F ocr_lang=en -F table_mode=fast -F do_table_structure=true -F files=@/work/scanned30.pdf 'http://$1/v1/convert/file'
    t1=\$(date +%s.%N); echo \"\$(echo \"\$t1-\$t0\"|bc)\"
  "
}
echo "GPU_30=$(timed bench-docling-gpu:5001 gpu30)"
echo "CPU_30=$(timed docling:5001 cpu30)"
echo "GPU_30b=$(timed bench-docling-gpu:5001 gpu30b)"
echo "CPU_30b=$(timed docling:5001 cpu30b)"
