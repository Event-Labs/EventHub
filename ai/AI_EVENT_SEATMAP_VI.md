# EventHub | AI Create Event và AI Create Seat Map

Tài liệu kỹ thuật cho nhóm phát triển, đối chiếu với workspace ngày 22/12/2026. Các đường dẫn bên dưới tính từ thư mục ai, trừ khi ghi khác. Số liệu dataset lấy từ JSONL và báo cáo audit trên máy. Thông số YOLO lấy từ metadata checkpoint. Lệnh train là hướng dẫn tái lập, chưa chạy huấn luyện mới.

| Câu hỏi | AI Create Event | AI Create Seat Map |
|---|---|---|
| Model học gì? | Đọc kế hoạch và sinh JSON theo schema | Tìm vị trí và phân loại vật thể trong ảnh |
| Đơn vị mẫu | Một tài liệu kèm JSON đáp án | Một ảnh kèm tập hộp giới hạn |
| Phần được train | Adapter LoRA trên mô hình ngôn ngữ | Detector YOLO11 từ trọng số có sẵn |
| Phần viết bằng code | Đọc file, kiểm tra ngày giờ, vé, hậu xử lý, điền form | Cắt ảnh, khử trùng lặp, lấy màu, dựng hàng, suy ra vùng và tọa độ |
| Dùng khi chạy | GGUF qua Ollama | Checkpoint .pt qua Ultralytics trong FastAPI |
| Cần giữ để train tiếp | Adapter, cấu hình, tokenizer, đúng base và dataset | Checkpoint, ảnh, nhãn, YAML, cấu hình train và split |

## 1. AI Create Event

### 1.1. Phân biệt hai thao tác

- **Tự động tạo từ kế hoạch** đi từ [AiDocumentExtractorModal](../frontend/src/pages/organizer/AiDocumentExtractorModal.jsx) qua POST /organizer/events/ai-extract-event. [Controller](../backend/src/modules/organizer/organizerEvents.controller.js) kiểm tra Organizer và quyền, chọn file hoặc raw_text, nhận note rồi gọi [aiDocumentParser.service.js](../backend/src/modules/organizer/aiDocumentParser.service.js). Đây là tác vụ có dataset extractor V3/V4.
- **Viết nội dung từ ý tưởng** đi từ [AiEventContentGeneratorModal](../frontend/src/pages/organizer/AiEventContentGeneratorModal.jsx) qua POST /organizer/events/ai-content-generation tới generateAiEventContent trong [organizerEvents.service.js](../backend/src/modules/organizer/organizerEvents.service.js). Prompt yêu cầu ba tựa đề, mô tả ngắn, HTML và tags. Có nội dung mẫu dự phòng. Service dùng cùng biến OLLAMA_EXTRACTION_MODEL. Chưa thấy bằng chứng 109 mẫu extractor dạy riêng tác vụ sáng tác này. Cần đánh giá riêng khả năng viết và khả năng trích xuất.

### 1.2. Model nào thực sự có trên máy?

Cấu hình backend đặt cả OLLAMA_EXTRACTION_MODEL và OLLAMA_FALLBACK_MODEL là eventhub-extractor-v4-q4. Lệnh ollama show xác nhận kiến trúc Qwen3, 4,0 tỷ tham số, embedding 2560, Q4_K_M. Ollama liệt kê khoảng 2,5 GB. Context kiến trúc 40.960 token, [Modelfile](Modelfile.extractor_v4_q4) đặt num_ctx 4096. Backend có thể ghi đè theo request. Khi dự toán context phải tính cả hướng dẫn, văn bản và JSON đầu ra.

- **SFT** là học có giám sát qua cặp đầu vào và câu trả lời chuẩn. Mô hình học dự đoán token tiếp theo. Script đưa hội thoại đã định dạng vào SFTTrainer qua cột text. Cần kiểm tra mask trước khi khẳng định loss chỉ tính ở phần trả lời.
- **LoRA** giữ trọng số nền W và học phần cập nhật hạng thấp ΔW = (α/r)BA. r là hạng, α điều chỉnh biên độ. Adapter chứa các tham số bổ sung. Cần đọc r, alpha và target_modules từ adapter_config.json của bản cha.
- **QLoRA** nạp nền ở 4 bit NF4 để giảm bộ nhớ khi học adapter. **Q4_K_M** là kiểu lượng tử hóa GGUF ở bước triển khai sau khi gộp. Hai bước có mục đích và định dạng riêng.
- Tên notebook 03 có chữ Qwen3 nhưng MODEL_ID trong code mặc định là Qwen/Qwen2.5-3B-Instruct, r=16, alpha=32. Không thể suy ra V4 dùng chính các giá trị này. V4 đọc base từ adapter cha, mặc định dự phòng Qwen/Qwen3-4B. Cần khớp kiến trúc trước khi dùng lại adapter.

### 1.3. Nguồn và cách tạo dataset

[Script V3](scripts/build_continued_sft_v3.py) ghép văn bản và kết quả tham chiếu theo tên file, bỏ metadata đánh giá, chuẩn hóa nhãn và áp dụng GOLD_REPAIRS. Dữ liệu tham chiếu lấy từ kết quả đánh giá trước, nên cần người kiểm tra lại với tài liệu gốc. Các đường dẫn DEFAULT_GOLD_EVAL_PATH, DEFAULT_DUMP_PATH trỏ tới file ngoài dự án, OLD_TEST_DIR trỏ tới thư mục cùng cấp EventHub. Muốn dựng từ đầu cần eval_all_docs_v3_out.json, all_test_docs_dump.json, 10 tài liệu cũ và [mẫu đa dạng V2](scripts/generate_diverse_samples_v2.py).

| Nguồn V4 | Train | Validation | Test | Tổng |
|---|---:|---:|---:|---:|
| test_doc_91 | 60 | 11 | 20 | 91 |
| old_test_10_replay | 7 | 1 | 2 | 10 |
| v2_diverse_replay | 8 | 0 | 0 | 8 |
| Tổng | 75 | 12 | 22 | 109 |

Đếm trực tiếp có 109 input_text khác nhau, báo cáo ghi 108 tiêu đề duy nhất và 0 cặp trùng tiêu đề giữa các tập. Tên nguồn test_doc_91 không có nghĩa toàn bộ 91 tài liệu là test độc lập. 15 mẫu cũ nằm sẵn trong train. Khi có file replay ngoài, tỷ lệ 0,4 có thể bổ sung tối đa 30 mẫu đủ điều kiện cho 75 mẫu train. Chưa có log chứng minh lần train phát hành đã dùng bao nhiêu mẫu bổ sung.

[Script V4](scripts/build_continued_sft_v4.py) đọc datasets/sft_continued_v3/dataset_all.jsonl, giữ split và sửa cách nhóm agenda cho 88 tài liệu. V3 và V4 cùng 109 đầu vào, không cộng thành 218. Ví dụ chương trình một tối có 18h đón khách, 19h khai mạc, 20h biểu diễn, 22h kết thúc. Nếu cùng một lượt vào cửa thì nhãn hợp lý là một phiên với giờ check-in riêng. Nếu bán vé riêng lúc 14h và 20h phải giữ hai phiên. Số tài liệu sửa nhãn không đo mức tăng độ chính xác.

Mỗi dòng dataset_all.jsonl có id, source_file, source_group, type, input_text, output_json, split. File train_sft.jsonl, validation_sft.jsonl, test_sft.jsonl chuyển thành messages gồm system (quy tắc), user (tài liệu), assistant (chuỗi JSON). Ví dụ rút gọn, không dùng trực tiếp làm nhãn đầy đủ:

~~~json
{"messages":[{"role":"system","content":"Trích xuất sự kiện thành JSON."},{"role":"user","content":"Đêm nhạc Mây, 20/11/2027 từ 19h đến 21h. VIP 50 vé, 500.000 đồng/vé."},{"role":"assistant","content":"{\"title\":\"Đêm nhạc Mây\",\"sessions\":[{\"start_date\":\"2027-11-20\",\"start_time\":\"19:00\",\"end_time\":\"21:00\"}],\"ticket_types\":[{\"name\":\"VIP\",\"quantity_total\":50,\"price\":500000}]}"}]}
~~~

Schema quan sát trong mẫu train gồm các nhóm sau.

| Nhóm | Khóa |
|---|---|
| Giới thiệu | title, category, tags, short_description, description |
| Địa điểm | venue_name, address_line, ward, district, province |
| sessions[] | session_name, start_date, start_time, end_date, end_time, checkin_start_time |
| ticket_types[] | name, price, quantity_total, description |
| Quy định | refund_policy, require_attendee_information, additional_terms |

Khi thêm mẫu mới, giữ nguyên SYSTEM_INSTRUCTION và quy ước giá trị thiếu của builder. Kiểm tra giá đồng Việt Nam, ngày qua nửa đêm, vé miễn phí, nhiều suất trong một ngày, thời gian bán vé và giờ check-in. Loại thông tin cá nhân không cần thiết. Nhóm các bản PDF, DOCX, bản dịch hoặc biến thể của cùng kế hoạch vào một split. Khóa tập test trước khi chỉnh prompt. Nếu đã dùng kết quả test để sửa nhãn hoặc quy tắc, bổ sung tập nghiệm thu mới.

### 1.4. Thực hành train

1. Sao lưu dataset và adapter. Nếu đã có đủ ba JSONL V4, có thể bỏ qua bước dựng dữ liệu. Khi chỉ có dataset_all V3, chạy python scripts/build_continued_sft_v4.py trong bản sao thư mục ai. Builder ghi lại các file V4. So sánh dataset_audit_report.json và kiểm tra thủ công các nhãn đã đổi.
2. Chuẩn bị GPU, môi trường riêng và adapter V3 có adapter_config.json cùng trọng số adapter. Không thấy adapter_config.json trong workspace khảo sát. GGUF đang chạy không thay thế được adapter cho lệnh này.
3. Dùng [notebook 07](colab/07_continued_train_v4.ipynb) trên Colab, sửa đường dẫn Drive cho dataset, adapter cha, đầu ra hoặc chạy script dưới đây từ ai trên máy có CUDA phù hợp. Đây là hai cách chạy cùng giai đoạn.

~~~powershell
python -m pip install -r requirements-qwen3-gpu.txt
python scripts/train_continued_v4.py --adapter-path ./adapters/eventhub_qwen_v3 --output-dir ./runs/v4_new/adapter --checkpoint-dir ./runs/v4_new/checkpoints --epochs 2 --learning-rate 3e-5 --batch-size 1 --grad-accum 8 --max-seq-length 5120 --seed 42
~~~

[Script train V4](scripts/train_continued_v4.py) tải base NF4, gắn adapter ở chế độ trainable, dùng SFTTrainer, cosine, warmup 8%, đánh giá và lưu theo epoch. Với một GPU, batch 1 tích lũy 8 lượt tương đương 8 mẫu mỗi lần cập nhật đầy đủ. 2 epoch là hai lượt qua train. Script có thể giảm giới hạn xuống 4096 khi VRAM dưới 14 GB. Notebook có nhánh 4096 hoặc 6144. Audit V4 ước tính tối đa train 3621, validation 3060, test 4818 token. Cần đo lại bằng tokenizer thực, kiểm tra phần cuối JSON có bị cắt.

Nếu mất adapter cha, ưu tiên khôi phục từ Drive hoặc checkpoint. Để tạo nhánh mới, dùng [03](colab/03_train_qwen3_eventhub.ipynb) làm khung khởi tạo LoRA, chủ động chọn Qwen/Qwen3-4B, sửa đường dẫn và template, tạo adapter đầu tiên từ tập SFT đã duyệt. [06](colab/06_continued_train_v3.ipynb) và 07 là các bước học tiếp khi có adapter tương thích. Có thể học trực tiếp nhãn V4 với adapter mới để xây baseline. Không tuyên bố tái tạo chính xác trọng số cũ nếu thiếu dữ liệu trước V3, revision, adapter hoặc log.

### 1.5. Xuất model và kết nối

Notebook 07 nạp lại đúng base và adapter, gọi merge_and_unload(), lưu mô hình Hugging Face và tokenizer, dùng llama.cpp convert_hf_to_gguf.py xuất F16 rồi llama-quantize thành Q8_0 hoặc Q4_K_M. Giữ adapter riêng trước khi gộp. Trên máy có V4 Q4, V3 Q4 và V3 Q8. Chỉ thấy Modelfile cho V4 Q8, chưa thấy GGUF V4 Q8 tương ứng.

~~~powershell
ollama show eventhub-extractor-v4-q4
# Với bản mới, sao chép Modelfile, sửa FROM tới GGUF vừa xuất và đặt tên khác
ollama create eventhub-extractor-candidate -f ./Modelfile.candidate
ollama show eventhub-extractor-candidate
~~~

Sau khi đối chiếu kết quả, đặt OLLAMA_EXTRACTION_MODEL ở backend bằng tên đã đăng ký và khởi động lại backend. Trong parser, temperature cho extractor nhận diện được là 0.0. Có xử lý retry, thử model dự phòng khi tên khác, rồi parser quy tắc. Hai tên hiện giống nhau nên không có model thứ hai ở nhánh này. Kết quả API đúng có thể do hậu xử lý. Đo riêng JSON thô, JSON sau parser và dữ liệu hiển thị trong [CreateEventPage](../frontend/src/pages/organizer/CreateEventPage.jsx).

### 1.6. Đánh giá

Chạy cùng bộ tài liệu trên base, V3, V4 và bản GGUF mới với cùng prompt và context. Báo cáo tỷ lệ JSON parse được, đúng schema, đúng số phiên, ngày giờ, số hạng vé, giá và số lượng chính xác. Ghép phiên theo ngày giờ và vé theo tên đã chuẩn hóa trước khi so sánh. Đo tỷ lệ tự điền dữ liệu thiếu, tỷ lệ dùng fallback, thời gian p50/p95. Trên 22 test, mỗi tài liệu làm thay đổi khoảng 4,55 điểm phần trăm của chỉ số đúng toàn tài liệu. [Test parser](../backend/src/modules/organizer/aiDocumentParser.test.js) hữu ích cho hồi quy quy tắc. Chưa xác nhận được một điểm chính xác end-to-end V4 từ bộ test độc lập.

## 2. AI Create Seat Map

### 2.1. Bằng chứng huấn luyện

[main.py](main.py) ưu tiên SEATMAP_MODEL_PATH nếu được đặt, rồi lần lượt tìm seatmap_yolo11s.pt, seatmap_yolo11n.pt, seatmap_yolo_best.pt ở cả development và production. Theo file hiện có, mặc định sẽ chọn 11s. Cần kiểm tra môi trường của tiến trình để biết bản đang phục vụ thực tế.

| Checkpoint | MB thập phân | Epoch cấu hình | Batch | Precision | Recall | mAP50 | mAP50–95 |
|---|---:|---:|---:|---:|---:|---:|---:|
| seatmap_yolo11s.pt | 19,27 | 80 | 4 | 0,99813 | 1,00000 | 0,995 | 0,99193 |
| seatmap_yolo11n.pt | 5,60 | 80 | 8 | 0,99765 | 0,99984 | 0,995 | 0,98835 |
| seatmap_yolo_best.pt | 5,60 | 100 | 8 | 0,99529 | 1,00000 | 0,995 | 0,98441 |

Các giá trị lấy từ train_args và train_metrics lưu trong .pt. Hai bản 11n và 11s ghi Ultralytics 8.4.202, yolo11n.pt hoặc yolo11s.pt, AdamW, đường dẫn /content/seatmap_workspace/data_colab.yaml. Với 11s thấy imgsz=1024, patience=20, lr0=0.001, lrf=0.01, weight_decay=0.0005, warmup_epochs=3, seed=0, max_det=420. Epoch cấu hình là giới hạn, có thể dừng sớm. Chưa thấy notebook train YOLO, data_colab.yaml, splits, ảnh và nhãn gốc trong ai. Chưa kết luận được số ảnh, nguồn ảnh, cách gán nhãn, tỷ lệ ảnh tổng hợp hay độ độc lập giữa train và validation.

Precision đo tỷ lệ phát hiện đúng trong các hộp dự đoán, recall đo tỷ lệ vật thể thật được tìm thấy. IoU là diện tích giao chia diện tích hợp của hai hộp. mAP50 lấy trung bình AP theo lớp ở ngưỡng IoU 0,50. mAP50–95 lấy trung bình trên nhiều ngưỡng từ 0,50 tới 0,95. **0,99193 không có nghĩa 99,193% sơ đồ hoàn chỉnh đúng.** Một sơ đồ 1.000 ghế chỉ cần thiếu một ghế đã sai tổng sức chứa.

### 2.2. Tạo dataset mới tương thích

Phần này là quy trình đề xuất. Giữ đúng thứ tự CLASS_MAP trong [reconstructor.py](src/seatmap/reconstructor.py) và names trong checkpoint.

| ID | Nhãn | Đối tượng |
|---:|---|---|
| 0 | seat | Một ghế riêng |
| 1 | stage | Sân khấu |
| 2 | standing_area | Khu đứng |
| 3 | screen | Màn hình |
| 4 | foh | Khu điều khiển âm thanh, ánh sáng |
| 5 | table | Bàn |
| 6 | entrance | Lối vào |
| 7 | obstacle | Vật cản |
| 8 | section_block | Khối khán đài hoặc khu ghế biểu diễn bằng một mảng |

1. Thu thập ảnh được phép sử dụng từ sơ đồ thật và ảnh xuất từ editor. Giữ mã địa điểm, mã bố cục gốc và phiên bản. Có thể sinh ảnh tổng hợp từ tọa độ editor, lưu hộp sau khi áp dụng scale, offset và xoay. Kiểm tra thủ công lớp và hộp bằng ảnh vẽ chồng.
2. Bao phủ hội trường, sân vận động, ghế cong, ghế dày, nhiều màu, nền sáng/tối, sơ đồ chỉ có khối, ảnh nén và ảnh không phải sơ đồ. Giữ ảnh thực chưa gặp để nghiệm thu.
3. Dùng công cụ gán nhãn hỗ trợ YOLO Detection. Khoanh sát từng ghế nhìn thấy. Quy định rõ cách xử lý ghế bị che, ghế vô hiệu hóa và biểu tượng trong chú giải. Tránh đồng thời gán cả khối và các ghế con nếu dễ dẫn tới sinh ghế hai lần. Lưu sơ đồ tham chiếu riêng cho màu, tên zone, hàng, số ghế và trạng thái, vì 9 lớp trên không mã hóa các thuộc tính đó.
4. Chia theo địa điểm hoặc bố cục gốc trước khi cắt ảnh hay đổi màu. Ví dụ đề xuất 80/10/10 theo nhóm. Tất cả biến thể của một ảnh nằm cùng tập. Kiểm tra số vật thể từng lớp ở mỗi tập, đặc biệt lớp hiếm như FOH.
5. Kiểm tra mỗi ảnh có đúng nhãn cùng tên, ID 0–8, hộp nằm trong ảnh, chiều rộng và cao dương, không trùng hộp. Ảnh âm tính có thể đi kèm file nhãn trống. Rà soát ảnh có số lượng ghế lớn hơn max_det.

~~~text
seatmap_workspace/
  data_colab.yaml
  images/train/map001.png
  labels/train/map001.txt
  images/val/...
  labels/val/...
  images/test/...
  labels/test/...
~~~

Mỗi dòng TXT có dạng class_id x_center y_center width height. Chia các giá trị ngang cho chiều rộng ảnh, dọc cho chiều cao. Ví dụ ảnh 1000 × 800, ghế từ (90, 150) đến (110, 170) có tâm (100, 160), kích thước 20 × 20. Dòng nhãn là:

~~~text
0 0.100000 0.200000 0.020000 0.025000
~~~

Mẫu data_colab.yaml, sửa path thành đường dẫn tuyệt đối trên máy train.

~~~yaml
path: /content/seatmap_workspace
train: images/train
val: images/val
test: images/test
names: [seat, stage, standing_area, screen, foh, table, entrance, obstacle, section_block]
~~~

### 2.3. Train và xuất checkpoint

Dùng môi trường Python riêng cho YOLO. Lệnh mẫu gần cấu hình 11s đã đọc, chưa khôi phục mọi tham số tăng cường dữ liệu hay phiên bản CUDA của lần chạy gốc. Chạy từ thư mục cha seatmap_workspace, GPU số 0. Kiểm tra trước vài ảnh và một epoch thử nghiệm với tên run riêng.

~~~powershell
python -m pip install ultralytics==8.4.202
yolo detect train model=yolo11s.pt data=seatmap_workspace/data_colab.yaml imgsz=1024 epochs=80 batch=4 patience=20 optimizer=AdamW lr0=0.001 lrf=0.01 weight_decay=0.0005 warmup_epochs=3 seed=0 max_det=420 device=0 project=runs/seatmap name=trial11s
yolo detect val model=runs/seatmap/trial11s/weights/best.pt data=seatmap_workspace/data_colab.yaml split=test imgsz=1024 max_det=2500
~~~

- Đổi sang yolo11n.pt, batch=8 và tên run khác để so sánh. Giữ nguyên tập test. max_det=2500 trong lệnh đo là đề xuất theo runtime để hạn chế cắt bớt ghế ở ảnh dày. Khi đối chiếu với run cũ, đo thêm ở 420.
- Kiểm tra results.csv, args.yaml, confusion matrix, ảnh validation cùng weights/best.pt và last.pt. Best dùng để nghiệm thu, last dùng tiếp tục lần chạy nếu còn trạng thái optimizer. Để fine-tune tập mới, có thể chọn model là đường dẫn tới checkpoint EventHub tương thích và tạo run mới.
- Tập trung vào box loss (định vị), cls loss (phân lớp), DFL (phân bố vị trí biên hộp). So sánh validation từng lớp, số ghế sai và độ trễ thực tế. Tránh chọn model chỉ từ loss train. Giới hạn phép biến đổi làm chữ bị lật hoặc làm ghế quá nhỏ.

### 2.4. Chạy thử dịch vụ

Từ thư mục ai, trong môi trường đã kích hoạt. Chỉnh SEATMAP_MODEL_PATH để thử best.pt mới mà vẫn giữ model cũ.

~~~powershell
python -m pip install -r requirements-seatmap.txt
$env:SEATMAP_MODEL_PATH = (Resolve-Path ./models/seatmap_yolo11s.pt).Path
python -m uvicorn main:app --host 127.0.0.1 --port 8001
~~~

Trong terminal thứ hai, thay map.png bằng ảnh kiểm thử có sẵn.

~~~powershell
Invoke-RestMethod http://127.0.0.1:8001/health
curl.exe -F "file=@map.png" http://127.0.0.1:8001/api/seatmap/predict
~~~

RapidOCR được import tùy chọn từ rapidocr_onnxruntime. File requirements-seatmap.txt hiện chưa liệt kê gói này. Kiểm tra OCR trên ảnh có tên vùng trước khi đánh giá chất lượng đọc chữ. Kiểm tra /health và một ảnh thật vì dịch vụ có thể tải model khi nhận yêu cầu đầu tiên.

### 2.5. Từ ảnh thành dữ liệu editor

1. [SeatMapEditor](../frontend/src/pages/organizer/SeatMapEditor.jsx) gọi POST /organizer/seat-maps/ai-generate. [seatMaps.service.js](../backend/src/modules/organizer/seatMaps.service.js) kiểm tra quyền, xác thực ảnh và thử SEATMAP_AI_URL mặc định http://127.0.0.1:8001, có thể thử AI_SERVICE_URL nếu khác.
2. FastAPI giải mã ảnh bằng OpenCV, gọi reconstruct_seatmap_from_yolo. Mặc định imgsz=1024, conf=0.18, iou=0.38. Conf lọc phát hiện yếu, IoU phục vụ loại hộp chồng lấn. Đây là ngưỡng suy luận, khác ngưỡng đánh giá mAP.
3. run_sahi_and_hybrid_inference chạy ảnh toàn cảnh và 5 ô chồng lấn gồm 4 góc và vùng giữa. Code tự triển khai cách cắt ảnh kiểu SAHI. Hộp được đưa về tọa độ ảnh gốc, lọc trùng và kiểm tra kích thước, tương phản. OpenCV distance transform hỗ trợ tìm ghế còn thiếu.
4. Phân tích màu ghế, nền, chú giải và chữ OCR nếu có. Gom màu thành zone, nhóm ghế theo hàng, suy ra sân khấu, vùng đứng và các khối. Có nhánh tự sinh lưới ghế từ section_block. Ghế suy ra từ khối cần xác nhận sức chứa với ban tổ chức.
5. Quy đổi sang hệ tọa độ editor với hằng số ghế 28 × 28, bước lưới 34 × 36. Ảnh bị đánh giá không hợp lệ trả HTTP 422. JSON hợp lệ có thể chứa layoutType, canvasBg, gridConfig, stageConfig, zones, seats, standingAreas, auxElements, detectionSummary.
6. Frontend lưu lịch sử chỉnh sửa, thay dữ liệu editor và gọi autoAlignSeatList. Kiểm tra cả trước và sau căn chỉnh, đặc biệt ghế cong. Organizer chủ động lưu. Trong luồng tạo địa điểm mới của AI Create Event, người dùng có thể mở editor rồi nhận seat_map_id và ASSIGNED hoặc bỏ qua và dùng GENERAL.

### 2.6. Đánh giá toàn hệ thống

| Dấu hiệu | Cách khoanh vùng |
|---|---|
| Mất ghế ở mép ô | So ảnh gốc, từng tile, hộp sau khử trùng và danh sách sau căn chỉnh |
| Đúng số ghế nhưng sai zone | Kiểm tra lấy mẫu màu, nền, chú giải và OCR |
| Ghế xuất hiện ở chú giải | Bổ sung ảnh âm tính và kiểm tra lọc vùng chú giải |
| Sơ đồ khối sinh sai sức chứa | So số ghế suy ra với sơ đồ thật, yêu cầu kiểm tra trước mở bán |
| Có đủ ghế nhưng hàng bị lệch | So JSON backend với kết quả autoAlignSeatList |
| API báo thành công nhưng sai lịch | So văn bản giải mã, JSON thô của Ollama, parser và state form |

Với từng ảnh, báo cáo sai số tuyệt đối số ghế, tỷ lệ sơ đồ đúng tổng ghế, đúng số ghế từng zone, ghế chồng nhau, sai vị trí sân khấu, tỷ lệ loại nhầm ảnh hợp lệ và thời gian chỉnh sửa bằng tay. Nếu ghép ghế theo khoảng cách tâm, chuẩn hóa hai hệ tọa độ rồi ghép một-một. Ghi rõ phần nào là phát hiện trực tiếp, phần nào là ghế sinh thêm.

## 3. Những gì cần bàn giao để có thể tái lập

- Git đang bỏ qua ai/datasets/ và *.pt trong ai. Một bản clone mới có thể thiếu cả dữ liệu và model. Lưu bản phát hành ở kho riêng có quyền truy cập thích hợp.
- **Event** cần văn bản đã xử lý, đáp án đã duyệt, danh sách split, prompt, base ID và revision, adapter cha và mới, tokenizer, log train, GGUF, Modelfile và báo cáo trước/sau lượng tử hóa.
- **Seat Map** cần ảnh gốc, nhãn, quy ước gán nhãn, nguồn và quyền sử dụng, YAML, nhóm split, notebook train, args.yaml, results.csv, best.pt, last.pt và sơ đồ tham chiếu cho nghiệm thu.
- **Cả hai** cần phiên bản mã nguồn, Python, thư viện, CUDA, GPU, seed, checksum file, tập nghiệm thu chưa dùng để chỉnh sửa và hướng dẫn chuyển lại model cũ. Không đưa dữ liệu cá nhân hoặc khóa dịch vụ vào bộ chia sẻ.

Các kết quả trên dựa vào kiểm tra file, cấu hình và metadata cục bộ. Chưa thực hiện train, benchmark độc lập hay chạy xuyên suốt giao diện đến lưu dữ liệu.
