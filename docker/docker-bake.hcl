variable "OCI_DIR" {
  default = "build/oci"
}

variable "GHA_CACHE" {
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
  cache-from = GHA_CACHE ? ["type=gha,scope=rollcall-${item}"] : []
  cache-to = GHA_CACHE ? ["type=gha,mode=max,scope=rollcall-${item}"] : []
  attest = ["type=provenance,mode=min"]
}
