cmake_minimum_required(VERSION 4.0)

find_package(cmake-bare REQUIRED PATHS node_modules/cmake-bare)
find_package(cmake-fetch REQUIRED PATHS node_modules/cmake-fetch)
find_package(cmake-harden REQUIRED PATHS node_modules/cmake-harden)

project(bare_bonjour_apple CXX)

fetch_package("github:holepunchto/libjstl#d38e6bb")

add_bare_module(bare_bonjour_apple)

harden(${bare_bonjour_apple})

target_sources(
  ${bare_bonjour_apple}
  PRIVATE
    binding.cc
)

target_link_libraries(
  ${bare_bonjour_apple}
  PRIVATE
    jstl
)
