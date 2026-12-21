//SPDX-License-Identifier: Unlicense
pragma solidity >=0.8.20;

import "@openzeppelin/contracts/token/ERC721/ERC721.sol";

// Unlike solmate's, OpenZeppelin's getApproved reverts for a token that does
// not exist, as ownerOf does.
contract TestERC721OpenZeppelin is ERC721("TestOZ721", "TSTOZ721") {}
