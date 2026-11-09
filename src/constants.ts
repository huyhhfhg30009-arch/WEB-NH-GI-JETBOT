import type {
  FeatureKey,
  JetBotComponentSpec,
  MusicTrack,
  ShowcaseProject,
} from './types.ts';

export const DEFAULT_JETBOT_THUMBNAIL =
  '/assets/aistudio/61Y98glw9hL_f41da22d.jpg';

export const FEATURE_META: Record<
  FeatureKey,
  {
    label: string;
    filterLabel: string;
    shortTag: string;
    description: string;
  }
> = {
  model_3d: {
    label: 'Mô hình 3D chi tiết',
    filterLabel: 'Đồ họa 3D chân thực',
    shortTag: 'Mô hình 3D chi tiết',
    description: 'Xoay 360°, phóng to thu nhỏ và quan sát vật liệu PBR chân thực',
  },
  control_sim: {
    label: 'Giả lập điều khiển 3D',
    filterLabel: 'Giả lập điều khiển',
    shortTag: 'Giả lập điều khiển 3D',
    description: 'Lái thử robot bằng bàn phím WASD kèm quét laser RPLIDAR 360°',
  },
  assembly_guide: {
    label: 'Hướng dẫn lắp đặt',
    filterLabel: 'Hướng dẫn lắp ráp',
    shortTag: 'Hướng dẫn lắp đặt',
    description: 'Phân rã từng tầng linh kiện (Exploded View) kèm quy trình lắp ráp',
  },
  component_specs: {
    label: 'Thông tin linh kiện',
    filterLabel: 'Chi tiết linh kiện',
    shortTag: 'Thông tin linh kiện',
    description: 'Bảng thông số kỹ thuật chi tiết của RPLIDAR A1, Jetson Nano và động cơ',
  },
};

export const FALLBACK_SHOWCASE_PROJECTS: ShowcaseProject[] = [
  {
    id: 1,
    title: 'JetBot ROS SLAM & RPLIDAR A1 Autonomous Navigator',
    author: 'Nhóm AI Robotics Bách Khoa (Team Alpha)',
    webappUrl: 'https://jetbot.org/master/examples/road_following.html',
    thumbnailUrl: '/assets/aistudio/61Y98glw9hL_f41da22d.jpg',
    description:
      'Mô hình 3D Waveshare JetBot ROS tích hợp cảm biến quét laser 360° RPLIDAR A1, camera góc rộng IMX219 trên giá đỡ chữ A xanh lá và cặp bánh mâm xanh dương 10 chấu. Hỗ trợ mô phỏng tia quét SLAM và điều khiển vi sai trực tiếp.',
    features: ['model_3d', 'control_sim', 'assembly_guide', 'component_specs'],
    likes: 28,
    createdAt: '2026-11-01T09:00:00.000Z',
    reviews: [
      {
        id: 101,
        projectId: 1,
        reviewerName: 'TS. Lê Hoàng Việt (Giảng viên Cơ điện tử)',
        stars: 5,
        comment:
          'Mô hình 3D RPLIDAR A1 và cụm bánh mâm xanh dương cực kỳ sát thực tế, tia quét SLAM rất trực quan.',
        createdAt: '2026-11-06T08:30:00.000Z',
      },
      {
        id: 102,
        projectId: 1,
        reviewerName: 'Trần Quốc Bảo (CLB Robotics)',
        stars: 5,
        comment:
          'Điều khiển mượt, phần mô phỏng góc quay bánh đa hướng dưới gầm rất chuẩn.',
        createdAt: '2026-11-07T10:15:00.000Z',
      },
      {
        id: 103,
        projectId: 1,
        reviewerName: 'Nguyễn Thảo Vy',
        stars: 5,
        comment: 'Giao diện đẹp, chạy ổn định trên trình duyệt.',
        createdAt: '2026-11-08T14:20:00.000Z',
      },
    ],
  },
  {
    id: 2,
    title: 'JetBot CAD Exploded Assembly & BOM Studio',
    author: 'CLB Kỹ thuật Robot & Tự động hóa (STEM Lab)',
    webappUrl: 'https://jetbot.org/master/bill_of_materials.html',
    thumbnailUrl:
      '/assets/aistudio/1793236899666_8889642223918690408_g3460653462225003312_d81b4cf262b03bcfbb460f7f3c478c22_5d89ca18.jpg',
    description:
      'Trình xem phân rã (Exploded View) toàn bộ kết cấu cơ khí nhiều tầng của JetBot: Mâm nhôm tròn xanh lá, 2 bánh đa hướng xoay 360° dưới gầm, bo mở rộng Waveshare, Jetson Nano kèm quạt 40mm và tháp RPLIDAR A1.',
    features: ['model_3d', 'assembly_guide', 'component_specs'],
    likes: 19,
    createdAt: '2026-11-03T14:30:00.000Z',
    reviews: [
      {
        id: 201,
        projectId: 2,
        reviewerName: 'Phạm Gia Huy (Kỹ sư Embedded)',
        stars: 5,
        comment:
          'Thanh trượt phân rã Exploded View giúp nhìn rõ từng tầng trụ đồng M3 và hộp pin 18650.',
        createdAt: '2026-11-06T11:00:00.000Z',
      },
      {
        id: 202,
        projectId: 2,
        reviewerName: 'Đặng Minh Khôi',
        stars: 4,
        comment: 'Rất hữu ích để tra cứu kết cấu lắp đặt thực tế.',
        createdAt: '2026-11-07T15:45:00.000Z',
      },
    ],
  },
  {
    id: 3,
    title: 'JetBot Teleop & Differential Kinematics Lab',
    author: 'Nguyễn Minh Quân & Trần Hoàng Nam (Lớp 12A1)',
    webappUrl: 'https://jetbot.org/master/examples/teleoperation.html',
    thumbnailUrl:
      '/assets/aistudio/1793236899845_8889642223918690408_g3460653462225003312_88e6207bc4ef2cb56e8c7a46b816381e_67e497ae.jpg',
    description:
      'Phòng thí nghiệm giả lập động học vi sai hai bánh (Differential Drive Kinematics) cho NVIDIA JetBot. Hỗ trợ điều khiển trực tiếp bằng bàn phím WASD, đo vận tốc góc từng bánh xe và kiểm tra quỹ đạo tránh vật cản.',
    features: ['model_3d', 'control_sim', 'component_specs'],
    likes: 24,
    createdAt: '2026-11-05T16:15:00.000Z',
    reviews: [
      {
        id: 301,
        projectId: 3,
        reviewerName: 'Vũ Hải Đăng (Đội tuyển STEM)',
        stars: 5,
        comment:
          'Tính toán vận tốc góc 2 bánh trái/phải chuẩn xác khi nhấn phím WASD.',
        createdAt: '2026-11-07T09:10:00.000Z',
      },
      {
        id: 302,
        projectId: 3,
        reviewerName: 'Hoàng Thanh Tùng',
        stars: 4,
        comment: 'Trải nghiệm lái thử thú vị và dễ hiểu.',
        createdAt: '2026-11-08T11:30:00.000Z',
      },
    ],
  },
];

export const JETBOT_COMPONENT_SPECS: JetBotComponentSpec[] = [
  {
    id: 'rplidar-a1',
    partKey: 'rplidar',
    name: 'Cảm biến quét Laser 360° SLAMTEC RPLIDAR A1M8',
    category: 'Cảm biến định vị & Bản đồ (2D LiDAR SLAM)',
    specSummary: 'Quét 360° toàn cảnh · Tốc độ 8.000 mẫu/giây · Bán kính đo 12m',
    detail:
      'Đặt ở tầng cao nhất trên cầu đỡ kim loại đen, truyền động bằng mô-tơ DC qua dây đai puli giúp đầu đọc laser quay liên tục ở tần số 5.5–10Hz phục vụ thuật toán ROS Hector/Cartographer SLAM.',
    powerOrInterface: '5V DC qua cổng A1 PWR · Giao tiếp UART nối tiếp · Có thể tháo rời',
  },
  {
    id: 'jetson-nano',
    partKey: 'jetsonBoard',
    name: 'NVIDIA Jetson Nano 4GB + Tản nhiệt & Quạt PWM 40mm',
    category: 'Bộ xử lý AI trung tâm (Edge AI SoM)',
    specSummary: 'GPU 128-core Maxwell · 4GB LPDDR4 · Quạt làm mát chủ động 40×40mm',
    detail:
      'Bo mạch xử lý trung tâm gắn quạt hút gió 40mm trực tiếp trên khối tản nhiệt nhôm đen, kết nối xuống bo mở rộng qua cầu USB Waveshare và cụm chân GPIO 40-pin.',
    powerOrInterface: 'Cổng Gigabit Ethernet RJ45 · 4× USB 3.0 · HDMI/DP · MIPI CSI-2',
  },
  {
    id: 'csi-camera',
    partKey: 'csiCamera',
    name: 'Giá đỡ chữ A nhôm Xanh lá + Camera góc rộng IMX219 160°',
    category: 'Thị giác máy tính (Optical Sensor)',
    specSummary: 'Sony IMX219 8MP · Khớp chỉnh góc nghiêng 2 vít vặn tay · Cáp AWM 20706',
    detail:
      'Gá trên trụ chữ A hợp kim nhôm anodized màu xanh lá ở mũi robot, cho phép nới lỏng 2 ốc vặn tay khía hai bên để điều chỉnh góc nhìn camera linh hoạt và truyền hình ảnh qua cáp dẹt trắng-xanh.',
    powerOrInterface: 'Cáp dẹt Ribbon 15-pin MIPI CSI-2 · 3280 × 2464 px · 1080p @ 30fps',
  },
  {
    id: 'chassis-3d',
    partKey: 'chassis',
    name: 'Mâm đế tròn Nhôm Anodized Xanh lá & 2 Bánh đa hướng xoay 360°',
    category: 'Kết cấu cơ khí gầm (Circular Alloy Base)',
    specSummary: 'Đế nhôm tròn phay CNC 2 hốc bánh · 2 bánh caster xoay 360° mũi & đuôi',
    detail:
      'Mâm tròn hợp kim nhôm màu xanh lá có 2 khe luồn dây động cơ ở tâm, kết hợp 2 bánh xe đa hướng (swivel caster) gá thép mạ crôm ở mũi và đuôi giúp robot cân bằng tuyệt đối khi tăng tốc.',
    powerOrInterface: 'Nhôm Anodized dày 3mm · 2× Bánh đa hướng cao su xám gá 4 ốc M3',
  },
  {
    id: 'dc-motors',
    partKey: 'wheels',
    name: 'Cặp bánh mâm Xanh dương 10 chấu + Động cơ DC giảm tốc có Encoder',
    category: 'Hệ truyền động vi sai (Differential Drive)',
    specSummary: 'Mâm nhôm Anodized Xanh dương 10 chấu · Lốp gai cao su · Động cơ 37GB Encoder',
    detail:
      'Hai động cơ DC giảm tốc vỏ kim loại bạc lắp đối xứng dưới gầm qua gá chữ L xanh lá, tích hợp đĩa xung Encoder 2 kênh A/B giúp đo chính xác tốc độ vòng quay (Odometry) của từng bánh xe.',
    powerOrInterface: 'Động cơ 12V DC có Encoder 6 dây · Khớp nối trục lục giác bằng đồng',
  },
  {
    id: 'battery-pack',
    partKey: 'batteryPack',
    name: 'Bo mở rộng Waveshare JetBot + Hộp pin 18650 & Cặp Ăng-ten Wi-Fi',
    category: 'Quản lý nguồn & Truyền thông (Power & RF)',
    specSummary: 'Khay 3 pin 18650 12.6V · Màn hình OLED I2C · 2 ăng-ten RP-SMA 2.4G/5G',
    detail:
      'Tích hợp mạch sạc và bảo vệ pin 12.6V, công tắc gạt ON/OFF, nút BOOT/RESET, màn hình OLED ở đuôi bo mạch và cặp ăng-ten Wi-Fi công suất cao gắn ở 2 góc sau của mâm tròn.',
    powerOrInterface: 'Nguồn sạc 12.6V · Giao tiếp I2C · Dual-band Wi-Fi MIMO 2 ăng-ten rời',
  },
];

export const DEFAULT_MUSIC_PLAYLIST: MusicTrack[] = [
  {
    id: 1,
    title: 'Lofi Hip Hop Radio — Beats to Study / Code Robotics',
    artist: 'Lofi Girl (YouTube)',
    sourceType: 'youtube',
    url: 'https://www.youtube.com/watch?v=jfKfPfyJRdk',
    youtubeId: 'jfKfPfyJRdk',
    addedBy: 'Host Quản Trị Viên',
    createdAt: '2026-11-01T08:00:00.000Z',
  },
  {
    id: 2,
    title: 'Synthwave Radio — ChillSynth / Retro Future AI Lab',
    artist: 'Lofi Girl Synthwave (YouTube)',
    sourceType: 'youtube',
    url: 'https://www.youtube.com/watch?v=4xDzrJKXOOY',
    youtubeId: '4xDzrJKXOOY',
    addedBy: 'Host Quản Trị Viên',
    createdAt: '2026-11-02T08:00:00.000Z',
  },
  {
    id: 3,
    title: 'Cyberpunk Coding & Robotics Ambient Mix',
    artist: 'Space Ambient (YouTube)',
    sourceType: 'youtube',
    url: 'https://www.youtube.com/watch?v=S_MOd40zlYU',
    youtubeId: 'S_MOd40zlYU',
    addedBy: 'Host Quản Trị Viên',
    createdAt: '2026-11-03T08:00:00.000Z',
  },
  {
    id: 4,
    title: 'Electronic Cyber Lab (Direct Web Audio MP3)',
    artist: 'SoundHelix Studio',
    sourceType: 'audio',
    url: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3',
    youtubeId: null,
    addedBy: 'Host Quản Trị Viên',
    createdAt: '2026-11-04T08:00:00.000Z',
  },
];

