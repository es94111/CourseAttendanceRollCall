# v0.15.2 清理舊部署設定 + 更新 Ragic 同步提示

本版移除已停用平台專用的部署設定。Docker 建置、健康檢查、資料庫遷移流程和 Ragic 同步邏輯維持不變。

## 本次變更

- [Ragic 同步頁](../src/components/admin/RagicDashboard.tsx)的中英文提示改用通用說明。管理員可直接核對伺服器設定，或按「立即同步」處理下一批工作。
- [設定範本](../.env.example)說明 Web 伺服器與排程各需哪些設定，變數名稱與預設值不變。使用獨立排程時，請依[排程說明](../README.md#選用排程)確認兩者使用相同的 `NEXTAUTH_URL`。
- 若站台依賴舊平台的設定檔，請在升級前將以下設定移到部署環境，並確認已生效。建置時指定 `docker/Dockerfile`，健康檢查路徑設為 `/api/health`、逾時 300 秒，停止服務時預留 30 秒讓連線結束。已自行管理這些設定的站台可沿用現有配置。

## 升級與還原

從 v0.15.1 升級無須新增環境變數或套用新遷移。先保留原映像 digest 和部署設定，再依來源核對版本。

- 使用本機預建 Compose 的站台，依 [Docker 部署](../README.md#docker-部署)核對 Docker Hub 上的 `es94111/courseattendancerollcall:v0.15.2`。[發布流程](../.github/workflows/docker-ci.yml)只有在設定 Docker Hub 發布帳號和權杖時才會推送至該平台。若指定標籤不可用，請保留原版。
- 使用 GHCR 的站台，依版本建置紀錄核對映像標籤與 digest。自行建置時，核對原始碼對應 `v0.15.2` 標籤。

更新後確認 `/api/health`、登入頁和測試課的投影串流。使用模擬資料核對 Ragic 的中英文提示，避免觸發真實同步。

若從 v0.15.1 升級後需要還原，請換回原映像和設定，無須回退資料庫。從更早版本升級時，請逐版核對發行說明，包括 [v0.15.1 的升級與還原步驟](https://github.com/es94111/CourseAttendanceRollCall/releases/tag/v0.15.1)。
