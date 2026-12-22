# Stack 1 of 2: the cluster. The platform stack runs afterwards and talks to the cluster
# through the kubeconfig file. Two stacks avoid configuring a provider from a resource
# that does not exist yet.

module "cluster" {
  source = "../../modules/kind-cluster"

  name            = var.cluster_name
  node_image      = var.node_image
  worker_count    = var.worker_count
  kubeconfig_path = pathexpand(var.kubeconfig_path)
}
