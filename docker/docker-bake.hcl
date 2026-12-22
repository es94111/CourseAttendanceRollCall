variable "OCI_DIR" {
  default = "build/oci"
}

variable "GHA_CACHE" {
  default = false
}

variable "GHA_CACHE_WRITE" {
  default = false
}

group "default" {
  targets = ["rollcall"]
}

target "docker-metadata-action" {}

target "rollcall" {
  name = item
  matrix = {
    item = ["runner", "web", "migrator"]
  }
  inherits = ["docker-metadata-action"]
  context = "."
  dockerfile = "docker/Dockerfile"
  target = item
  platforms = ["linux/amd64"]
  output = ["type=oci,dest=${OCI_DIR}/${item},tar=false"]
  # runner 的建置階段涵蓋 web 與 migrator，三個 target 共用它的快取，只寫一次。
  cache-from = GHA_CACHE ? ["type=gha,scope=rollcall-runner"] : []
  cache-to = GHA_CACHE && GHA_CACHE_WRITE && item == "runner" ? ["type=gha,mode=max,scope=rollcall-runner,ignore-error=true"] : []
  attest = ["type=provenance,mode=min"]
}
