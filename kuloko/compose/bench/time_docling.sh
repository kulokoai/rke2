#!/bin/sh
# args: HOST  LABEL
HOST="$1"; LABEL="$2"
OPTS='-F to_formats=md -F do_ocr=true -F force_ocr=false -F ocr_engine=easyocr -F ocr_lang=en -F table_mode=fast -F do_table_structure=true -F files=@/work/scanned.pdf'
# warm-up (load OCR models into the active device)
echo "[$LABEL] warmup..."
curl -s -o /dev/null $OPTS "http://$HOST/v1/convert/file"
# timed runs
for i in 1 2; do
  t0=$(date +%s.%N)
  code=$(curl -s -o /work/out_${LABEL}.json -w '%{http_code}' $OPTS "http://$HOST/v1/convert/file")
  t1=$(date +%s.%N)
  echo "[$LABEL] run $i: http=$code  time=$(echo "$t1 - $t0" | bc)s"
done
