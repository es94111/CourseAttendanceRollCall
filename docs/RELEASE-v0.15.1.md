# v0.15.1 點名操作指南 + 私密安全通報

這次更新文件和發行版本標記，點名流程、應用程式原始碼、套件及資料庫結構與 v0.15.0 相同。

## 這次更新

- [操作指南](../README.md)加入兩門測試課、單次代開、遲到門檻及出席表核對範例。開發者可以分開驗證本機測試、資料庫和 Google 登入。
- [安全通報](../SECURITY.md)提供通報範本。請登入 [GitHub Security](https://github.com/es94111/CourseAttendanceRollCall/security) 選擇 **Report a vulnerability**，勿附學生個資或憑證。這項功能由本專案的 GitHub 設定提供，自行部署應用程式不會自動開啟。
- [Codex 開發指引](../AGENTS.md)列出各類變更需要核對的程式與測試。[Claude Code](../CLAUDE.md) 匯入同一份規則，避免兩套指令各自演變。

## 升級與還原

- 已使用 v0.15.0 的站台可直接閱讀新文件，無須重新部署、套用新遷移或調整環境變數。從更早版本升級時，先依序核對所跨版本的說明，包括 [v0.15.0 的代開遷移](./RELEASE-v0.15.0.md)。
- 使用本機預建映像的 [Compose 設定](https://github.com/es94111/CourseAttendanceRollCall/blob/v0.15.1/docker/docker-compose.local.yml)指定 Docker Hub 的 `es94111/courseattendancerollcall:v0.15.1`。只有設定 Docker Hub 發布帳號與權杖的工作流程才會推送至該平台。先依 [Docker 部署](https://github.com/es94111/CourseAttendanceRollCall/blob/v0.15.1/README.md#docker-部署)核對映像，若該標籤尚未發布，請保留 v0.15.0，等版本發布完成再更新。
- 若選擇更新映像，先保留原映像識別碼和設定，更新後確認 `/api/health`、登入頁和授權測試帳號。要還原到 v0.15.0 時可換回原映像和設定，無須回退資料庫。
